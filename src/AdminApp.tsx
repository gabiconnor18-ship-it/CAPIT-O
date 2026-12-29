import React, { useEffect, useRef, useState } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { AdminPanel } from './components/AdminPanel';
import { ShieldCheck, Lock, Mail, Eye, EyeOff, AlertCircle, LogOut } from 'lucide-react';

/**
 * Aplicativo de ADMINISTRAÇÃO da Capitão Embalagens (rota /admin).
 * Separado do app do cliente: login próprio, sem cadastro, e só entra
 * quem está na tabela `admins` — conta comum é deslogada com erro.
 */
function AdminContent() {
  const { authConfigured, authReady, isLogged, isAdmin, user, loginCustomer, logoutCustomer } = useApp();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const rejectingRef = useRef(false);

  // Sessão existente de conta que não é admin: desloga e avisa.
  useEffect(() => {
    if (authReady && isLogged && !isAdmin && !rejectingRef.current) {
      rejectingRef.current = true;
      setError("Esta conta não tem acesso de administração.");
      void logoutCustomer().finally(() => { rejectingRef.current = false; });
    }
  }, [authReady, isLogged, isAdmin, logoutCustomer]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!authConfigured) {
      setError("Login indisponível: Supabase não configurado neste ambiente.");
      return;
    }
    if (!email.trim() || !password) {
      setError("E-mail e senha são obrigatórios.");
      return;
    }
    setBusy(true);
    try {
      const result = await loginCustomer(email.trim(), password);
      if (!result.isAdmin) {
        rejectingRef.current = true;
        await logoutCustomer();
        rejectingRef.current = false;
        setPassword("");
        setError("Esta conta não tem acesso de administração.");
        return;
      }
      setPassword("");
    } catch (err: any) {
      setError(err.message || "Erro ao efetuar autenticação.");
    } finally {
      setBusy(false);
    }
  };

  const inputClass = "auth-input w-full bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 pl-10 pr-4 py-2.5 rounded-2xl text-sm font-medium text-gray-900 dark:text-gray-50 placeholder:text-gray-500 dark:placeholder:text-gray-400 caret-amber-600 dark:caret-amber-300 outline-none focus:ring-2 focus:ring-amber-400/40 focus:border-amber-400 transition-all";

  if (!authReady) {
    return (
      <div className="min-h-screen bg-gray-950 text-amber-300 flex items-center justify-center text-sm font-bold">
        Verificando sessão…
      </div>
    );
  }

  if (!isLogged || !isAdmin) {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-gray-900 border border-amber-500/50 rounded-3xl shadow-2xl p-6 space-y-4 text-center">
          <div className="mx-auto w-12 h-12 bg-amber-950/60 rounded-full flex items-center justify-center border border-amber-500/50">
            <ShieldCheck className="w-5 h-5 text-amber-400" />
          </div>
          <div>
            <h1 className="text-base font-black text-white tracking-tight">Capitão Embalagens — Administração</h1>
            <p className="text-[11px] text-gray-300 mt-1">Área restrita da equipe. Entre com a conta de administrador da loja.</p>
          </div>

          {error && (
            <div className="p-3 bg-red-950/40 text-red-300 rounded-2xl text-[11px] font-bold text-left flex items-start gap-2 border border-red-900">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          {!authConfigured && (
            <div className="p-3 bg-amber-950/40 text-amber-200 rounded-2xl text-[11px] font-bold text-left flex items-start gap-2 border border-amber-900">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>Login indisponível: o Supabase não está configurado neste ambiente.</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3 text-left">
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-extrabold text-gray-300 tracking-wider">E-mail do administrador</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  type="email"
                  required
                  placeholder="seu.email@exemplo.com"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-extrabold text-gray-300 tracking-wider">Senha</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  placeholder="Sua senha secreta"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={`${inputClass} pr-11`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(prev => !prev)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-gray-400 hover:text-white hover:bg-gray-700 transition-colors cursor-pointer"
                  aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                  title={showPassword ? "Ocultar senha" : "Mostrar senha"}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={!authConfigured || busy}
              className="w-full bg-gradient-to-r from-amber-400 to-amber-500 text-slate-900 font-extrabold py-2.5 rounded-2xl text-xs shadow-md shadow-amber-500/20 transition-all mt-4 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {!authConfigured ? "Login indisponível" : busy ? "Aguarde..." : "Entrar como Administração"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-100 dark:bg-gray-950">
      <header className="bg-gray-950 text-white border-b border-amber-500/40">
        <div className="max-w-7xl mx-auto px-4 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-10 h-10 bg-amber-400 rounded-2xl flex items-center justify-center">
              <ShieldCheck className="w-5 h-5 text-slate-900" />
            </span>
            <div className="text-left">
              <h1 className="text-sm font-black tracking-tight leading-tight">Capitão Embalagens — Administração</h1>
              <p className="text-[11px] text-gray-400">{user.email}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void logoutCustomer()}
            className="bg-gray-800 hover:bg-gray-700 text-gray-200 font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <LogOut className="w-4 h-4" /> Sair
          </button>
        </div>
      </header>
      <main className="max-w-7xl mx-auto px-4 py-6">
        <AdminPanel />
      </main>
    </div>
  );
}

export default function AdminApp() {
  return (
    <AppProvider>
      <AdminContent />
    </AppProvider>
  );
}
