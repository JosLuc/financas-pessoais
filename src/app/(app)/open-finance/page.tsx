import { redirect } from "next/navigation";

/** A antiga tela de Open Finance agora faz parte de "Bancos e saldo". */
export default function OpenFinancePage() {
  redirect("/bancos");
}
