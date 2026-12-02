import { createHash } from 'node:crypto'
import { env } from '../config/env.js'

export const isKakaoConfigured = Boolean(env.kakaoRestApiKey && env.kakaoClientSecret)

function kakaoRedirectUri(): string {
  return new URL('/api/auth/kakao/callback', env.appOrigin).href
}

export function kakaoAuthorizationUrl(state: string, verifier: string, reauthenticate: boolean): string {
  const url = new URL('https://kauth.kakao.com/oauth/authorize')
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: env.kakaoRestApiKey,
    redirect_uri: kakaoRedirectUri(),
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...(reauthenticate ? { prompt: 'login' } : {}),
  }).toString()
  return url.href
}

export async function getKakaoIdentity(code: string, verifier: string): Promise<{
  subject: string
  accessToken: string
  displayName: string
}> {
  const tokenResponse = await fetch('https://kauth.kakao.com/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: env.kakaoRestApiKey,
      client_secret: env.kakaoClientSecret,
      redirect_uri: kakaoRedirectUri(),
      code,
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(8000),
  })
  if (!tokenResponse.ok) throw new Error('Kakao token exchange failed')
  const { access_token: accessToken } = await tokenResponse.json()
  if (typeof accessToken !== 'string' || !accessToken) throw new Error('Missing Kakao access token')

  const profileUrl = new URL('https://kapi.kakao.com/v2/user/me')
  profileUrl.searchParams.set('property_keys', JSON.stringify(['kakao_account.profile']))
  const profileResponse = await fetch(profileUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(8000),
  })
  if (!profileResponse.ok) throw new Error('Kakao profile lookup failed')
  // Kakao returns a 64-bit JSON number. Preserve its digits before rounding.
  const { id: subject, kakao_account: account } = JSON.parse(
    await profileResponse.text(),
    (key: string, value: unknown, context?: { source?: string }) =>
      key === 'id' && typeof value === 'number'
        ? context?.source ?? (Number.isSafeInteger(value) ? String(value) : undefined)
        : value,
  ) as { id?: string; kakao_account?: { profile?: { nickname?: string } } }
  if (typeof subject !== 'string' || !/^[1-9]\d{0,18}$/.test(subject)) throw new Error('Invalid Kakao subject')

  const nickname = account?.profile?.nickname
  const displayName = typeof nickname === 'string' ? Array.from(nickname.trim()).slice(0, 100).join('') : ''
  return { subject, accessToken, displayName: displayName || '화링고' }
}

export async function unlinkKakao(accessToken: string): Promise<void> {
  const response = await fetch('https://kapi.kakao.com/v1/user/unlink', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw new Error('Kakao unlink failed')
}
