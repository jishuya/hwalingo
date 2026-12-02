import { apiFetch } from './apiFetch'
export const socialProviderNames = { kakao: '카카오', naver: '네이버', google: '구글' } as const
export type SocialProvider = keyof typeof socialProviderNames

export interface AuthUser {
  id: string
  email: string | null
  displayName: string
  loginProvider?: SocialProvider
}

interface AuthResponse {
  user: AuthUser
}

interface ErrorResponse {
  message?: string
}

interface MessageResponse {
  message: string
}

export type ForgotPasswordResponse = MessageResponse

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await apiFetch(path, {
    ...options,
    credentials: 'include',
    headers: options?.body ? { 'Content-Type': 'application/json', ...options.headers } : options?.headers,
  })

  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as ErrorResponse
    throw new Error(error.message ?? '요청을 처리하지 못했습니다.')
  }

  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}

export function getCurrentUser(): Promise<AuthResponse> {
  return request('/api/auth/me')
}

export function login(email: string, password: string): Promise<AuthResponse> {
  return request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password, rememberMe: true }),
  })
}

export function signup(email: string, password: string, displayName: string): Promise<AuthResponse> {
  return request('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password, displayName }),
  })
}

export function forgotPassword(email: string): Promise<ForgotPasswordResponse> {
  return request('/api/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
  })
}

export function resetPassword(email: string, resetCode: string, password: string): Promise<MessageResponse> {
  return request('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify({ email, resetCode, password }),
  })
}

export function logout(): Promise<void> {
  return request('/api/auth/logout', { method: 'POST' })
}

export function updateProfile(displayName: string): Promise<AuthResponse> {
  return request('/api/auth/me', { method: 'PATCH', body: JSON.stringify({ displayName }) })
}

export function changePassword(currentPassword: string, newPassword: string): Promise<MessageResponse> {
  return request('/api/auth/password', { method: 'PATCH', body: JSON.stringify({ currentPassword, newPassword }) })
}

export function deleteAccount(password: string): Promise<void> {
  return request('/api/auth/me', { method: 'DELETE', body: JSON.stringify({ password }) })
}

export async function startSocialAuthentication(provider: SocialProvider, deletion = false): Promise<void> {
  const path = '/api/auth/' + provider + (deletion ? '/delete/start' : '/start')
  const { url } = await request<{ url: string }>(path, { method: 'POST', body: '{}' })
  window.location.assign(url)
}
