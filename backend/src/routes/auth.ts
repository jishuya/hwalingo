import bcrypt from 'bcryptjs'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { Router, type CookieOptions, type RequestHandler, type Response } from 'express'
import jwt from 'jsonwebtoken'
import { pool } from '../config/database.js'
import { env } from '../config/env.js'
import { QUIZ_RULES } from '../config/quizRules.js'
import { requireAuth } from '../middleware/requireAuth.js'
import { getSocialIdentity, isSocialConfigured, socialAuthorizationUrl, socialProviders, unlinkSocial, type SocialProvider } from '../services/socialLogin.js'
import { isMailConfigured, sendPasswordResetCode } from '../services/mail.js'


interface UserRow {
  id: string
  email: string | null
  password_hash: string | null
  display_name: string
  login_provider?: SocialProvider | null
}

interface PublicUser {
  id: string
  email: string | null
  displayName: string
  loginProvider?: SocialProvider
}

interface PasswordResetRow {
  id: string
  user_id: string
}

const SESSION_COOKIE = 'hwalingo_session'
const SHORT_SESSION_SECONDS = 60 * 60 * 24
const LONG_SESSION_SECONDS = 60 * 60 * 24 * 30
const socialLoginProvider = `CASE WHEN password_hash IS NULL THEN (
  SELECT provider FROM social_identities WHERE user_id = users.id ORDER BY provider LIMIT 1
) END AS login_provider`

export const authRouter = Router()

function passwordValidationMessage(password: string): string | undefined {
  if (password.length < 8 || password.length > 72 || !/[^A-Za-z0-9\s]/.test(password)) {
    return '비밀번호는 8자 이상이며 특수문자를 1개 이상 포함해야 합니다.'
  }
}

function hashResetCode(code: string): string {
  return createHash('sha256').update(code).digest('hex')
}

function publicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    ...(user.login_provider ? { loginProvider: user.login_provider } : {}),
  }
}

function setSessionCookie(response: Response, userId: string, rememberMe: boolean): void {
  const maxAgeSeconds = rememberMe ? LONG_SESSION_SECONDS : SHORT_SESSION_SECONDS
  const token = jwt.sign({ userId }, env.jwtSecret, { expiresIn: maxAgeSeconds })
  const cookieOptions: CookieOptions = {
    httpOnly: true,
    secure: env.nodeEnv === 'production',
    sameSite: 'lax',
    path: '/',
    ...(rememberMe ? { maxAge: maxAgeSeconds * 1000 } : {}),
  }

  response.cookie(SESSION_COOKIE, token, cookieOptions)
}

authRouter.post('/signup', async (request, response, next) => {
  try {
    const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : ''
    const password = typeof request.body.password === 'string' ? request.body.password : ''
    const displayName = typeof request.body.displayName === 'string' ? request.body.displayName : ''

    if (/[ㄱ-ㅎㅏ-ㅣ가-힣]/.test(email)) {
      response.status(400).json({ status: 'error', message: '이메일 주소에는 한글을 사용할 수 없습니다.' })
      return
    }
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      response.status(400).json({ status: 'error', message: '올바른 이메일을 입력해주세요.' })
      return
    }
    const passwordError = passwordValidationMessage(password)
    if (passwordError) {
      response.status(400).json({ status: 'error', message: passwordError })
      return
    }
    if (!displayName) {
      response.status(400).json({ status: 'error', message: '이름을 입력해주세요.' })
      return
    }
    if (/\s/.test(displayName)) {
      response.status(400).json({ status: 'error', message: '이름에는 띄어쓰기를 사용할 수 없습니다.' })
      return
    }
    if (displayName.length < 2 || displayName.length > 20) {
      response.status(400).json({ status: 'error', message: '이름은 2자 이상 20자 이하로 입력해주세요.' })
      return
    }
    if (!/^[A-Za-zㄱ-ㅎㅏ-ㅣ가-힣]+$/.test(displayName)) {
      response.status(400).json({ status: 'error', message: '이름에는 한글과 영문만 사용할 수 있습니다.' })
      return
    }

    const passwordHash = await bcrypt.hash(password, 12)
    const client = await pool.connect()
    let user: UserRow
    try {
      await client.query('BEGIN')
      const result = await client.query<UserRow>(
        `INSERT INTO users (email, password_hash, display_name)
         VALUES ($1, $2, $3)
         RETURNING id, email, password_hash, display_name`,
        [email, passwordHash, displayName],
      )
      user = result.rows[0]
      await client.query(
        `INSERT INTO user_settings (user_id, quiz_question_count) VALUES ($1, $2)`,
        [user.id, QUIZ_RULES.defaultQuestionCount],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    setSessionCookie(response, user.id, false)
    response.status(201).json({ user: publicUser(user) })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
      response.status(409).json({ status: 'error', message: '이미 가입된 이메일입니다.' })
      return
    }
    next(error)
  }
})

authRouter.post('/login', async (request, response, next) => {
  try {
    const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : ''
    const password = typeof request.body.password === 'string' ? request.body.password : ''
    const rememberMe = request.body.rememberMe === true

    const result = await pool.query<UserRow>(
      `SELECT id, email, password_hash, display_name
       FROM users WHERE email = $1`,
      [email],
    )
    const user = result.rows[0]

    if (!user?.password_hash || !(await bcrypt.compare(password, user.password_hash))) {
      response.status(401).json({ status: 'error', message: '이메일 또는 비밀번호가 올바르지 않습니다.' })
      return
    }

    setSessionCookie(response, user.id, rememberMe)
    response.json({ user: publicUser(user) })
  } catch (error) {
    next(error)
  }
})

authRouter.post('/forgot-password', async (request, response, next) => {
  try {
    if (!isMailConfigured) {
      response.status(503).json({ status: 'error', message: '이메일 발송 설정이 완료되지 않았습니다.' })
      return
    }

    const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : ''
    const result = await pool.query<Pick<UserRow, 'id'>>('SELECT id FROM users WHERE email = $1 AND password_hash IS NOT NULL', [email])
    const user = result.rows[0]

    if (!user) {
      response.json({ message: '가입된 이메일이라면 재설정 코드를 전송했습니다.' })
      return
    }

    const resetCode = randomInt(100000, 1000000).toString()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('DELETE FROM password_reset_tokens WHERE user_id = $1 OR expires_at <= NOW()', [user.id])
      await client.query(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '15 minutes')`,
        [user.id, hashResetCode(resetCode)],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }

    try {
      await sendPasswordResetCode(email, resetCode)
    } catch (error) {
      await pool.query('DELETE FROM password_reset_tokens WHERE user_id = $1 AND token_hash = $2', [user.id, hashResetCode(resetCode)])
      console.error('Password reset email delivery failed', error)
      response.status(502).json({ status: 'error', message: '인증코드 이메일을 보내지 못했습니다. 잠시 후 다시 시도해주세요.' })
      return
    }

    response.json({ message: '가입된 이메일이라면 재설정 코드를 전송했습니다.' })
  } catch (error) {
    next(error)
  }
})

authRouter.post('/reset-password', async (request, response, next) => {
  try {
    const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : ''
    const resetCode = typeof request.body.resetCode === 'string' ? request.body.resetCode.trim() : ''
    const password = typeof request.body.password === 'string' ? request.body.password : ''
    const passwordError = passwordValidationMessage(password)

    if (passwordError) {
      response.status(400).json({ status: 'error', message: passwordError })
      return
    }
    if (!/^\d{6}$/.test(resetCode)) {
      response.status(400).json({ status: 'error', message: '6자리 재설정 코드를 입력해주세요.' })
      return
    }

    const tokenResult = await pool.query<PasswordResetRow>(
      `SELECT prt.id, prt.user_id
       FROM password_reset_tokens prt
       JOIN users u ON u.id = prt.user_id
       WHERE u.email = $1 AND u.password_hash IS NOT NULL AND prt.token_hash = $2
         AND prt.used_at IS NULL AND prt.expires_at > NOW()
       ORDER BY prt.created_at DESC LIMIT 1`,
      [email, hashResetCode(resetCode)],
    )
    const token = tokenResult.rows[0]
    if (!token) {
      response.status(400).json({ status: 'error', message: '재설정 코드가 올바르지 않거나 만료되었습니다.' })
      return
    }

    const passwordHash = await bcrypt.hash(password, 12)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [passwordHash, token.user_id])
      await client.query('UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1', [token.id])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }

    response.json({ message: '비밀번호가 변경되었습니다.' })
  } catch (error) {
    next(error)
  }
})

authRouter.get('/me', requireAuth, async (request, response, next) => {
  try {
    const result = await pool.query<UserRow>(
      `SELECT id, email, password_hash, display_name, ${socialLoginProvider}
       FROM users WHERE id = $1`,
      [request.auth!.userId],
    )
    const user = result.rows[0]

    if (!user) {
      response.clearCookie(SESSION_COOKIE, { path: '/' })
      response.status(401).json({ status: 'error', message: '사용자를 찾을 수 없습니다.' })
      return
    }
    response.json({ user: publicUser(user) })
  } catch (error) {
    next(error)
  }
})

authRouter.patch('/me', requireAuth, async (request, response, next) => {
  try {
    const displayName = typeof request.body.displayName === 'string' ? request.body.displayName.trim() : ''
    if (displayName.length < 2 || displayName.length > 20 || /\s/.test(displayName) || !/^[A-Za-zㄱ-ㅎㅏ-ㅣ가-힣]+$/.test(displayName)) {
      response.status(400).json({ status: 'error', message: '이름은 띄어쓰기 없이 한글과 영문 2~20자로 입력해주세요.' })
      return
    }
    const result = await pool.query<UserRow>(
      `UPDATE users SET display_name = $1, updated_at = NOW() WHERE id = $2
       RETURNING id, email, password_hash, display_name, ${socialLoginProvider}`,
      [displayName, request.auth!.userId],
    )
    response.json({ user: publicUser(result.rows[0]) })
  } catch (error) {
    next(error)
  }
})

authRouter.patch('/password', requireAuth, async (request, response, next) => {
  try {
    const currentPassword = typeof request.body.currentPassword === 'string' ? request.body.currentPassword : ''
    const newPassword = typeof request.body.newPassword === 'string' ? request.body.newPassword : ''
    const passwordError = passwordValidationMessage(newPassword)
    if (passwordError) {
      response.status(400).json({ status: 'error', message: passwordError })
      return
    }
    const result = await pool.query<Pick<UserRow, 'password_hash'>>('SELECT password_hash FROM users WHERE id = $1', [request.auth!.userId])
    if (!result.rows[0]?.password_hash || !(await bcrypt.compare(currentPassword, result.rows[0].password_hash))) {
      response.status(400).json({ status: 'error', message: '현재 비밀번호가 올바르지 않습니다.' })
      return
    }
    const passwordHash = await bcrypt.hash(newPassword, 12)
    await pool.query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [passwordHash, request.auth!.userId])
    response.json({ message: '비밀번호가 변경되었습니다.' })
  } catch (error) {
    next(error)
  }
})

authRouter.delete('/me', requireAuth, async (request, response, next) => {
  try {
    const password = typeof request.body.password === 'string' ? request.body.password : ''
    const result = await pool.query<Pick<UserRow, 'password_hash'>>('SELECT password_hash FROM users WHERE id = $1', [request.auth!.userId])
    if (!result.rows[0]?.password_hash || !(await bcrypt.compare(password, result.rows[0].password_hash))) {
      response.status(400).json({ status: 'error', message: '현재 비밀번호가 올바르지 않습니다.' })
      return
    }
    await pool.query('DELETE FROM users WHERE id = $1', [request.auth!.userId])
    response.clearCookie(SESSION_COOKIE, { path: '/' })
    response.status(204).send()
  } catch (error) {
    next(error)
  }
})

authRouter.post('/logout', (_request, response) => {
  response.clearCookie(SESSION_COOKIE, { path: '/' })
  response.status(204).send()
})

function socialFlowCookie(provider: SocialProvider): string {
  const prefix = env.nodeEnv === 'production' ? '__Host-' : ''
  return prefix + 'hwalingo_' + provider + '_flow'
}

const SOCIAL_FLOW_SECONDS = 600
const socialCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: env.nodeEnv === 'production',
  sameSite: 'lax',
  path: '/',
}

const startSocial = (provider: SocialProvider): RequestHandler => (request, response) => {
  response.set('Cache-Control', 'no-store')
  if (!isSocialConfigured(provider)) {
    response.status(503).json({ message: '이 소셜 로그인을 현재 사용할 수 없습니다.' })
    return
  }
  const accountId = request.auth?.userId
  const state = `${accountId ? 'delete.' : 'login.'}${randomBytes(32).toString('base64url')}`
  const verifier = randomBytes(32).toString('base64url')
  const flow = jwt.sign({ state, verifier, accountId }, env.jwtSecret, {
    audience: provider + '-flow',
    expiresIn: SOCIAL_FLOW_SECONDS,
  })
  response.cookie(socialFlowCookie(provider), flow, { ...socialCookieOptions, maxAge: SOCIAL_FLOW_SECONDS * 1000 })
  response.json({ url: socialAuthorizationUrl(provider, state, verifier, Boolean(accountId)) })
}

async function findOrCreateSocialUser(provider: SocialProvider, subject: string, profileName: unknown): Promise<string> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Serialize first logins for this identity so only one user is created.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`social:${provider}:${subject}`])
    const identity = await client.query<{ user_id: string }>(
      'SELECT user_id FROM social_identities WHERE provider = $1 AND subject = $2',
      [provider, subject],
    )
    let userId = identity.rows[0]?.user_id
    if (!userId) {
      const name = typeof profileName === 'string' ? profileName.replace(/\0/g, '').trim() : ''
      const displayName = Array.from(name).slice(0, 100).join('') || '화링고'
      const { rows } = await client.query<{ id: string }>(
        'INSERT INTO users (display_name) VALUES ($1) RETURNING id',
        [displayName],
      )
      userId = rows[0].id
      await client.query(
        'INSERT INTO social_identities (user_id, provider, subject) VALUES ($1, $2, $3)',
        [userId, provider, subject],
      )
      await client.query(
        'INSERT INTO user_settings (user_id, quiz_question_count) VALUES ($1, $2)',
        [userId, QUIZ_RULES.defaultQuestionCount],
      )
    }
    await client.query('COMMIT')
    return userId
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

const completeSocial = (provider: SocialProvider): RequestHandler => async (request, response) => {
  response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  const redirectToLogin = (outcome: string) => {
    const url = new URL('/login', env.appOrigin)
    url.searchParams.set(provider, outcome)
    response.redirect(303, url.href)
  }
  const { code, state, error: providerError } = request.query
  const flowCookie = request.cookies?.[socialFlowCookie(provider)]
  let flow
  try {
    flow = jwt.verify(flowCookie, env.jwtSecret, { audience: provider + '-flow', algorithms: ['HS256'] })
  } catch {
    // An expired or absent flow can be restarted from the login button.
  }
  if (!flow || typeof flow === 'string' || flow.state !== state || typeof flow.verifier !== 'string') {
    redirectToLogin('expired')
    return
  }
  response.clearCookie(socialFlowCookie(provider), socialCookieOptions)
  if (providerError === 'access_denied') {
    redirectToLogin('cancelled')
    return
  }
  if (!isSocialConfigured(provider) || typeof code !== 'string' || !code || code.length > 2048) {
    redirectToLogin('failed')
    return
  }

  const accountId = flow.accountId as string | undefined
  if (accountId !== undefined) {
    try {
      const session = jwt.verify(request.cookies?.[SESSION_COOKIE], env.jwtSecret)
      if (typeof session === 'string' || session.userId !== accountId) throw new Error('Session mismatch')
    } catch {
      redirectToLogin('expired')
      return
    }
  }

  try {
    const identity = await getSocialIdentity(provider, code, flow.verifier, flow.state).catch(() => null)
    if (!identity) {
      redirectToLogin('failed')
      return
    }

    if (accountId) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await client.query(
          `DELETE FROM users
           WHERE id = $1 AND password_hash IS NULL AND EXISTS (
             SELECT 1 FROM social_identities WHERE user_id = users.id AND provider = $3 AND subject = $2
           )
           RETURNING id`,
          [accountId, identity.subject, provider],
        )
        if (!result.rowCount) {
          await client.query('ROLLBACK')
          redirectToLogin('wrong-account')
          return
        }
        await unlinkSocial(provider, identity.accessToken)
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
      response.clearCookie(SESSION_COOKIE, { path: '/' })
      redirectToLogin('deleted')
      return
    }

    const userId = await findOrCreateSocialUser(provider, identity.subject, identity.profileName)
    setSessionCookie(response, userId, true)
    response.redirect(303, new URL('/study', env.appOrigin).href)
  } catch (error) {
    console.error('Social callback failed', provider, error)
    redirectToLogin('failed')
  }
}

const requireSocialJson: RequestHandler = (request, response, next) => {
  if (!request.is('application/json')) {
    response.status(415).json({ message: '소셜 인증 요청 형식이 올바르지 않습니다.' })
    return
  }
  next()
}

for (const provider of socialProviders) {
  authRouter.get('/' + provider, (_request, response) => {
    response.set('Cache-Control', 'no-store').json({ enabled: isSocialConfigured(provider) })
  })
  authRouter.post('/' + provider + '/start', requireSocialJson, startSocial(provider))
  authRouter.get('/' + provider + '/callback', completeSocial(provider))
  authRouter.post('/' + provider + '/delete/start', requireSocialJson, requireAuth, startSocial(provider))
}
