// Envoi d'e-mails (vérification d'adresse, mot de passe oublié, codes de connexion, invitations) : SMTP ou Resend.
import { createTransport } from 'nodemailer'
import { config } from './config'
import { db } from './db'

const mail = config.mail
const smtp =
  mail?.kind === 'smtp'
    ? createTransport({
        host: mail.host,
        port: mail.port,
        secure: mail.secure,
        requireTLS: !mail.secure,
        auth: { user: mail.user, pass: mail.pass },
        connectionTimeout: 5_000,
        greetingTimeout: 5_000,
        socketTimeout: 10_000,
      })
    : null

export const mailEnabled = () => !!mail

export async function sendMail(to: string, subject: string, text: string) {
  if (!mail) throw new Error('Envoi d’e-mail non configuré')
  if (mail.kind === 'smtp') {
    try {
      await smtp!.sendMail({ from: mail.from, to, subject, text })
    } catch (error) {
      // Les réponses du relais peuvent contenir des détails d'authentification : seul le code est gardé
      const { code } = error as { code?: string }
      throw new Error(`Envoi SMTP impossible${typeof code === 'string' && /^E[A-Z]+$/.test(code) ? ` (${code})` : ''}`)
    }
    return
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${mail.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: mail.from, to: [to], subject, text }),
    signal: AbortSignal.timeout(8_000),
  })
  await res.body?.cancel().catch(() => undefined)
  if (!res.ok) throw new Error(`Envoi d’e-mail refusé (HTTP ${res.status})`)
}

/** Envoi sans attendre (les pages répondent tout de suite), échec journalisé sans l'adresse */
export function sendMailSoon(to: string, subject: string, text: string) {
  void sendMail(to, subject, text).catch((e) => console.error('[mail]', (e as Error).message))
}

export const otpByMail = (userId: number) => !!(db.prepare('SELECT otp FROM mail_prefs WHERE user_id = ?').get(userId) as { otp: number } | undefined)?.otp

export function setOtpByMail(userId: number, on: boolean) {
  db.prepare('INSERT INTO mail_prefs (user_id, otp) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET otp = excluded.otp').run(userId, on ? 1 : 0)
}
