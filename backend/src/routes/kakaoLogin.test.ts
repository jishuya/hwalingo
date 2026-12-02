import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import cookieParser from 'cookie-parser'
import express from 'express'

const execute = promisify(execFile)

test('Social OAuth preserves user IDs, supports email-free signup, and rejects invalid state', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'hwalingo-kakao-test-'))
  const pgBin = process.env.PG_BINDIR ?? '/usr/lib/postgresql/16/bin'
  const data = join(directory, 'data')
  let started = false
  let closePool: (() => Promise<void>) | undefined
  let closeApp: (() => Promise<void>) | undefined
  try {
    await execute(join(pgBin, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-locale'])
    await execute(join(pgBin, 'pg_ctl'), ['-D', data, '-l', join(directory, 'postgres.log'), '-o', `-k ${directory} -h '' -p 55445`, '-w', 'start'])
    started = true
    Object.assign(process.env, {
      PGHOST: directory, PGPORT: '55445', PGDATABASE: 'postgres', PGUSER: 'postgres', PGPASSWORD: 'test',
      JWT_SECRET: 'kakao-login-test', DB_SSL: 'false', NODE_ENV: 'test',
      KAKAO_REST_API_KEY: 'test-key', KAKAO_CLIENT_SECRET: 'test-secret', APP_ORIGIN: 'https://hwalingo.example.test/',
      NAVER_CLIENT_ID: 'naver-id', NAVER_CLIENT_SECRET: 'naver-secret',
      GOOGLE_CLIENT_ID: 'google-id', GOOGLE_CLIENT_SECRET: 'google-secret',
    })
    const { pool } = await import('../config/database.js')
    closePool = () => pool.end()
    await pool.query(await readFile(new URL('../../../docs/db.sql', import.meta.url), 'utf8'))
    await pool.query('DROP TABLE social_identities; ALTER TABLE users ALTER COLUMN email SET NOT NULL, ALTER COLUMN password_hash SET NOT NULL')
    for (const migration of ['012_quiz_question_count_setting.sql', '022_kakao_login.sql']) {
      await pool.query(await readFile(new URL('../../sql/' + migration, import.meta.url), 'utf8'))
    }
    const legacySubject = '123456789'
    const { rows: [legacyUser] } = await pool.query<{ id: string }>(
      "INSERT INTO users (email, display_name, kakao_subject) VALUES ('legacy@example.test', '기존이름', $1) RETURNING id",
      [legacySubject],
    )
    await pool.query("INSERT INTO learning_activities (user_id, activity_type) VALUES ($1, 'vocabulary')", [legacyUser.id])
    const migration = await readFile(new URL('../../sql/023_social_identities.sql', import.meta.url), 'utf8')
    await pool.query(migration)
    await pool.query(migration)

    const { authRouter } = await import('./auth.js')
    const app = express()
    app.use(express.json(), cookieParser())
    app.use('/api/auth', authRouter)
    const server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server.once('listening', resolve))
    closeApp = () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const base = `http://127.0.0.1:${address.port}/api/auth`

    const localFetch = fetch
    const appOrigin = 'https://hwalingo.example.test'
    const redirectUri = appOrigin + '/api/auth/kakao/callback'
    const assertRedirect = (response: Response, path: string) => {
      assert.equal(response.status, 303)
      assert.equal(response.headers.get('location'), appOrigin + path)
    }
    const fetchUser = async (session: string) => {
      const response = await localFetch(base + '/me', { headers: { cookie: session } })
      assert.equal(response.status, 200)
      return (await response.json()).user
    }
    const subject = '1376016924429759243'
    let kakaoSubject = subject
    let nickname: string | undefined = '화랑이 123'
    let providerEmail: string | undefined
    const challenges = new Map<string, string>()
    let unlinkCount = 0
    const kakaoFetch = t.mock.method(globalThis, 'fetch', async (input: string | URL, options?: RequestInit) => {
      const url = new URL(input)
      if (url.pathname === '/oauth/token') {
        const body = options?.body as URLSearchParams
        const verifier = body.get('code_verifier') ?? ''
        assert.equal(createHash('sha256').update(verifier).digest('base64url'), challenges.get(body.get('code') ?? ''))
        assert.equal(body.get('client_secret'), 'test-secret')
        assert.equal(body.get('redirect_uri'), redirectUri)
        return Response.json({ access_token: 'test-access-token' })
      }
      assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer test-access-token')
      if (url.pathname === '/v1/user/unlink') {
        unlinkCount += 1
        return Response.json({ id: kakaoSubject })
      }
      assert.equal(url.pathname, '/v2/user/me')
      assert.deepEqual(JSON.parse(url.searchParams.get('property_keys')!), ['kakao_account.profile'])
      const account = { email: providerEmail, profile: { nickname } }
      return new Response(`{"id":${kakaoSubject},"kakao_account":${JSON.stringify(account)}}`)
    })

    const send = (path: string, body: object, cookie = '') => localFetch(base + path, {
      method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', cookie },
    })
    const cookie = (response: Response, name: string) => {
      const match = response.headers.getSetCookie().find(value => value.startsWith(name + '='))
      assert.ok(match)
      return match.split(';')[0]
    }
    const start = async (session = '') => {
      const path = session ? '/kakao/delete' : '/kakao'
      const response = await send(path + '/start', {}, session)
      assert.equal(response.status, 200)
      const authorization = new URL((await response.json()).url)
      assert.equal(authorization.searchParams.get('redirect_uri'), redirectUri)
      const state = authorization.searchParams.get('state')!
      challenges.set(state, authorization.searchParams.get('code_challenge')!)
      const cookies = [cookie(response, 'hwalingo_kakao_flow'), session].filter(Boolean).join('; ')
      return (callbackState = state) => {
        const params = new URLSearchParams({ state: callbackState, code: state })
        return localFetch(base + '/kakao/callback?' + params, { headers: { cookie: cookies }, redirect: 'manual' })
      }
    }

    const first = await start()
    assertRedirect(await first('wrong-state'), '/login?kakao=expired')
    assert.equal(kakaoFetch.mock.callCount(), 0)
    assert.equal((await pool.query('SELECT 1 FROM social_identities WHERE subject = $1', [subject])).rowCount, 0)

    const second = await start()
    const [created, concurrent] = await Promise.all([first(), second()])
    assertRedirect(created, '/study')
    assertRedirect(concurrent, '/study')
    const session = cookie(created, 'hwalingo_session')
    const user = await fetchUser(session)
    assert.deepEqual(await fetchUser(cookie(concurrent, 'hwalingo_session')), user)
    assert.equal(user.loginProvider, 'kakao')
    assert.equal(user.displayName, '화랑이 123')
    const account = await pool.query('SELECT email, password_hash FROM users WHERE id = $1', [user.id])
    assert.deepEqual(account.rows[0], { email: null, password_hash: null })
    assert.equal((await pool.query('SELECT 1 FROM users')).rowCount, 2)
    assert.equal((await pool.query('SELECT 1 FROM user_settings WHERE user_id = $1', [user.id])).rowCount, 1)

    const updated = await localFetch(base + '/me', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', cookie: session },
      body: JSON.stringify({ displayName: '새이름' }),
    })
    assert.equal(updated.status, 200)
    assert.equal((await updated.json()).user.loginProvider, 'kakao')
    nickname = '다른닉네임'
    const returning = await (await start())()
    assertRedirect(returning, '/study')
    assert.deepEqual(await fetchUser(cookie(returning, 'hwalingo_session')), { ...user, displayName: '새이름' })

    kakaoSubject = legacySubject
    const legacy = await (await start())()
    assertRedirect(legacy, '/study')
    const migrated = await fetchUser(cookie(legacy, 'hwalingo_session'))
    assert.equal(migrated.id, legacyUser.id)
    assert.equal(migrated.displayName, '기존이름')
    assert.equal((await pool.query('SELECT 1 FROM learning_activities WHERE user_id = $1', [migrated.id])).rowCount, 1)

    const emailCredentials = { email: 'email-user@example.test', password: 'email-password!', displayName: '이메일' }
    assert.equal((await send('/signup', emailCredentials)).status, 201)
    const emailLogin = await send('/login', emailCredentials)
    assert.equal(emailLogin.status, 200)
    const emailUser = (await emailLogin.json()).user

    kakaoSubject = '1376016924429759244'
    nickname = undefined
    providerEmail = emailCredentials.email
    const distinct = await (await start())()
    assertRedirect(distinct, '/study')
    const socialUser = await fetchUser(cookie(distinct, 'hwalingo_session'))
    assert.notEqual(socialUser.id, emailUser.id)
    assert.equal(socialUser.email, null)
    assert.equal(socialUser.displayName, '화링고')
    assert.deepEqual(await fetchUser(cookie(emailLogin, 'hwalingo_session')), emailUser)
    assertRedirect(await (await start(session))(), '/login?kakao=wrong-account')
    assert.equal(unlinkCount, 0)

    kakaoSubject = subject
    const deletion = await (await start(session))()
    assertRedirect(deletion, '/login?kakao=deleted')
    assert.equal(unlinkCount, 1)
    assert.equal((await pool.query('SELECT 1 FROM users WHERE id = $1', [user.id])).rowCount, 0)
    assert.equal((await pool.query('SELECT 1 FROM social_identities WHERE user_id = $1', [user.id])).rowCount, 0)

    const socialSubject = 'shared-subject'
    const socialUsers = new Set<string>()
    for (const provider of ['naver', 'google'] as const) {
      const google = provider === 'google'
      let authorization: URL
      let profileSubject = socialSubject
      const initialName = google ? 'Google 프로필' : '네이버 별명'
      let profileName = initialName
      let revocations = 0
      kakaoFetch.mock.mockImplementation(async (input: string | URL, options?: RequestInit) => {
        const url = new URL(input)
        if (url.pathname.endsWith('/token')) {
          const body = options?.body as URLSearchParams
          assert.equal(body.get('client_secret'), provider + '-secret')
          if (google) {
            assert.equal(body.get('redirect_uri'), appOrigin + '/api/auth/google/callback')
            assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), authorization.searchParams.get('code_challenge'))
          } else {
            assert.equal(body.get('state'), authorization.searchParams.get('state'))
          }
          return Response.json({ access_token: 'test-social-token' })
        }
        if (url.pathname.endsWith('/revoke')) {
          const body = options?.body as URLSearchParams
          assert.equal(body.get('token'), 'test-social-token')
          if (!google) {
            assert.equal(body.get('client_id'), 'naver-id')
            assert.equal(body.get('client_secret'), 'naver-secret')
            assert.equal(body.get('token_type_hint'), 'access_token')
          }
          revocations++
          return new Response(null, { status: 200 })
        }
        assert.equal(url.pathname, google ? '/v1/userinfo' : '/v1/nid/me')
        assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer test-social-token')
        return Response.json(google ? { sub: profileSubject, name: profileName } : { resultcode: '00', response: { id: profileSubject, nickname: profileName } })
      })

      const begin = async (accountSession = '') => {
        const endpoint = '/' + provider
        const response = await send(endpoint + (accountSession ? '/delete' : '') + '/start', {}, accountSession)
        assert.equal(response.status, 200)
        authorization = new URL((await response.json()).url)
        assert.equal(authorization.searchParams.get('client_id'), provider + '-id')
        if (google) assert.equal(authorization.searchParams.get('scope'), 'openid profile')
        assert.equal(authorization.searchParams.get('redirect_uri'), appOrigin + '/api/auth' + endpoint + '/callback')
        const flow = cookie(response, 'hwalingo_' + provider + '_flow')
        const cookies = [flow, accountSession].filter(Boolean).join('; ')
        return (callbackProvider = provider) => {
          const params = new URLSearchParams({ state: authorization.searchParams.get('state')!, code: 'test-code' })
          return localFetch(base + '/' + callbackProvider + '/callback?' + params, {
            headers: { cookie: cookies }, redirect: 'manual',
          })
        }
      }
      const callback = await begin()
      const otherProvider = google ? 'naver' : 'google'
      assertRedirect(await callback(otherProvider), '/login?' + otherProvider + '=expired')
      const created = await callback()
      assertRedirect(created, '/study')
      const session = cookie(created, 'hwalingo_session')
      const user = await fetchUser(session)
      assert.equal(user.loginProvider, provider)
      assert.equal(user.email, null)
      assert.equal(user.displayName, initialName)
      socialUsers.add(user.id)
      profileName = '변경된 제공자 이름'
      const returning = await (await begin())()
      assertRedirect(returning, '/study')
      assert.deepEqual(await fetchUser(cookie(returning, 'hwalingo_session')), user)
      assert.equal((await pool.query('SELECT 1 FROM social_identities WHERE provider = $1 AND subject = $2 AND user_id = $3', [provider, socialSubject, user.id])).rowCount, 1)

      profileSubject = 'wrong-subject'
      assertRedirect(await (await begin(session))(), '/login?' + provider + '=wrong-account')
      assert.equal(revocations, 0)
      profileSubject = socialSubject
      assertRedirect(await (await begin(session))(), '/login?' + provider + '=deleted')
      assert.equal(revocations, 1)
    }
    assert.equal(socialUsers.size, 2)
  } finally {
    await closeApp?.()
    await closePool?.()
    if (started) await execute(join(pgBin, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'])
    await rm(directory, { recursive: true, force: true })
  }
})
