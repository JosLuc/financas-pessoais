"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient, isAllowedEmail } from "@/lib/supabase/server";

/**
 * Só entrar: o cadastro pelo app foi removido (acesso restrito aos e-mails de ALLOWED_EMAILS). O usuário é criado
 * no painel do Supabase. Desative também "Allow new users to sign up" em Authentication → Providers.
 */
const schema = z.object({
  email: z.email("E-mail inválido"),
  password: z.string().min(8, "A senha precisa de pelo menos 8 caracteres").max(256),
});

export type LoginState = { error?: string; message?: string };

export async function authenticate(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const parsed = schema.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const { email, password } = parsed.data;

  if (!isAllowedEmail(email)) return { error: "Este app é pessoal: e-mail não autorizado." };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { error: "E-mail ou senha incorretos (ou e-mail ainda não confirmado)." };
  redirect("/");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
