import { createHash } from 'node:crypto'
import { env } from '../config/env.js'
import { getKakaoIdentity, isKakaoConfigured, kakaoAuthorizationUrl, unlinkKakao } from './kakao.js'

export const socialProviders = ['kakao', 'naver', 'google'] as const
export type SocialProvider = typeof socialProviders[number]

const providers = {
  naver: {
    clientId: process.env.NAVER_CLIENT_ID?.trim(),
    clientSecret: process.env.NAVER_CLIENT_SECRET?.trim(),
    authorize: 'https://nid.naver.com/oauth2.0/authorize',
    token: 'https://nid.naver.com/oauth2.0/token',
    profile: 'https://openapi.naver.com/v1/nid/me',
  },
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    profile: 'https://openidconnect.googleapis.com/v1/userinfo',
  },
}

export function isSocialConfigured(provider: SocialProvider): boolean {
  if (provider === 'kakao') return isKakaoConfigured
  return Boolean(providers[provider].clientId && providers[provider].clientSecret)
}

function redirectUri(provider: SocialProvider): string {
  return new URL('/api/auth/' + provider + '/callback', env.appOrigin).href
}

export function socialAuthorizationUrl(provider: SocialProvider, state: string, verifier: string, deletion: boolean): string {
  if (provider === 'kakao') return kakaoAuthorizationUrl(state, verifier, deletion)
  const config = providers[provider]
  const url = new URL(config.authorize)
  url.search = new URLSearchParams({
    client_id: config.clientId!,
    response_type: 'code',
    redirect_uri: redirectUri(provider),
    state,
  }).toString()
  if (provider === 'google') {
    url.searchParams.set('scope', 'openid profile')
    url.searchParams.set('prompt', 'select_account')
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'))
    url.searchParams.set('code_challenge_method', 'S256')
  } else if (deletion) {
    url.searchParams.set('auth_type', 'reauthenticate')
  }
  return url.href
}

export async function getSocialIdentity(provider: SocialProvider, code: string, verifier: string, state: string) {
  if (provider === 'kakao') return getKakaoIdentity(code, verifier)
  const config = providers[provider]
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: config.clientId!,
    client_secret: config.clientSecret!,
    code,
    ...(provider === 'google' ? { redirect_uri: redirectUri(provider), code_verifier: verifier } : { state }),
  })
  const tokenResponse = await fetch(config.token, { method: 'POST', body, signal: AbortSignal.timeout(8000) })
  if (!tokenResponse.ok) throw new Error('Social token exchange failed')
  const { access_token: accessToken } = await tokenResponse.json()
  if (typeof accessToken !== 'string' || !accessToken) throw new Error('Missing social access token')

  const profileResponse = await fetch(config.profile, {
    headers: { Authorization: 'Bearer ' + accessToken },
    signal: AbortSignal.timeout(8000),
  })
  if (!profileResponse.ok) throw new Error('Social profile lookup failed')
  const profile = await profileResponse.json()
  const subject = provider === 'google' ? profile.sub : profile.resultcode === '00' && profile.response?.id
  if (typeof subject !== 'string' || !subject || subject.length > 255 || subject.includes('\0')) {
    throw new Error('Invalid social subject')
  }
  return { subject, accessToken, profileName: provider === 'google' ? profile.name : profile.response?.nickname }
}

export async function unlinkSocial(provider: SocialProvider, accessToken: string): Promise<void> {
  if (provider === 'kakao') return unlinkKakao(accessToken)
  const config = providers[provider]
  const body = new URLSearchParams({ token: accessToken })
  if (provider === 'naver') {
    body.set('client_id', config.clientId!)
    body.set('client_secret', config.clientSecret!)
    body.set('token_type_hint', 'access_token')
  }
  const url = provider === 'google' ? 'https://oauth2.googleapis.com/revoke' : 'https://nid.naver.com/oauth2.0/revoke'
  const response = await fetch(url, { method: 'POST', body, signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error('Social unlink failed')
}
