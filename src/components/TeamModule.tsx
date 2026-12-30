import React, { useCallback, useEffect, useState } from 'react';
import {
  clientAdminTeamList, clientAdminTeamCreate, clientAdminTeamUpdate,
  clientAdminTeamRemove, STAFF_ROLE_LABEL,
} from '../supabase';
import type { StaffRole, TeamProfile } from '../supabase';
import { AlertTriangle, Plus, Trash2, UserCheck, UserX, Users } from 'lucide-react';

/**
 * Equipe e perfis (só administrador): criar atendente, gerente e
 * administrador, trocar papel, desativar e remover acesso.
 * O backend valida tudo de novo (último admin e a si mesmo protegidos).
 */

const ROLE_HELP: Record<StaffRole, string> = {
  atendente: 'PDV, Histórico de Pedidos, Atendimento e impressão de comandas/cupons.',
  gerente: 'Tudo do atendente + Catálogo, Estoque, Faturamento, Relatórios e Financeiro (cupons).',
  admin: 'Tudo, incluindo Configurações da loja e gerenciar a equipe.',
};

const inputClass = "w-full bg-white border border-gray-300 px-3 py-2 rounded-xl text-sm text-gray-900 placeholder:text-gray-500 outline-none focus:ring-2 focus:ring-orange-400/40 focus:border-orange-400";
const cardClass = "bg-white p-4 sm:p-5 rounded-2xl border border-gray-200 shadow-xs";

export const TeamModule: React.FC = () => {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [profiles, setProfiles] = useState<TeamProfile[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<StaffRole>('atendente');

  const load = useCallback(async () => {
    try {
      const data = await clientAdminTeamList();
      setAvailable(data.available);
      setProfiles(data.profiles);
    } catch (err: any) {
      setError(err.message || 'Erro ao carregar a equipe.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (action: () => Promise<{ profiles: TeamProfile[]; createdAccount?: boolean }>, okMsg: string) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const data = await action();
      setProfiles(data.profiles);
      setNotice(okMsg);
      return data;
    } catch (err: any) {
      setError(err.message || 'Não foi possível concluir. Tente de novo.');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const data = await run(
      () => clientAdminTeamCreate({ name: name.trim(), email: email.trim(), password, role }),
      `Perfil de ${STAFF_ROLE_LABEL[role].toLowerCase()} criado para ${name.trim()}. Passe o e-mail e a senha inicial para a pessoa entrar em /admin.`
    );
    if (data) {
      if (data.createdAccount === false) {
        setNotice('Este e-mail já tinha conta na loja: o acesso de equipe foi liberado nela, com a senha que a pessoa já usa (a senha inicial informada não alterou a conta).');
      }
      setName('');
      setEmail('');
      setPassword('');
      setRole('atendente');
    }
  };

  const handleRole = (profile: TeamProfile, next: StaffRole) => {
    if (next === profile.role) return;
    void run(
      () => clientAdminTeamUpdate(profile.userId, { role: next }),
      `${profile.name} agora é ${STAFF_ROLE_LABEL[next].toLowerCase()}.`
    );
  };

  const handleToggleActive = (profile: TeamProfile) => {
    void run(
      () => clientAdminTeamUpdate(profile.userId, { active: !profile.active }),
      profile.active
        ? `Acesso de ${profile.name} desativado. A pessoa não entra mais no /admin.`
        : `Acesso de ${profile.name} reativado.`
    );
  };

  const handleRemove = (profile: TeamProfile) => {
    if (!window.confirm(`Remover ${profile.name} da equipe? A conta continua existindo como cliente comum, mas perde o acesso ao /admin.`)) return;
    void run(
      () => clientAdminTeamRemove(profile.userId),
      `${profile.name} foi removido(a) da equipe.`
    );
  };

  return (
    <div className="space-y-4">
      <div className={cardClass}>
        <h3 className="font-black text-gray-900 flex items-center gap-2">
          <Users className="w-5 h-5 text-[#0B3D91]" /> Papéis da equipe
        </h3>
        <ul className="mt-2 space-y-1 text-sm text-gray-600">
          {(Object.keys(ROLE_HELP) as StaffRole[]).map(r => (
            <li key={r}><strong className="text-gray-900">{STAFF_ROLE_LABEL[r]}:</strong> {ROLE_HELP[r]}</li>
          ))}
        </ul>
      </div>

      {error && (
        <div className="p-3 bg-red-50 text-red-700 rounded-2xl text-sm font-bold flex items-start gap-2 border border-red-200" role="alert">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="p-3 bg-emerald-50 text-emerald-700 rounded-2xl text-sm font-bold border border-emerald-200" role="status">
          {notice}
        </div>
      )}

      {available === false && (
        <div className="p-4 bg-amber-50 text-amber-800 rounded-2xl text-sm border border-amber-200 space-y-1">
          <p className="font-black flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" /> Perfis ainda não ativados no banco
          </p>
          <p>
            Para criar atendentes e gerentes, execute o arquivo <strong>PERFIS.sql</strong> no
            SQL Editor do Supabase (uma única vez) e volte aqui. Até lá, quem já tem acesso
            continua como administrador total e nada muda na loja.
          </p>
        </div>
      )}

      <form onSubmit={handleCreate} className={`${cardClass} space-y-3`}>
        <h3 className="font-black text-gray-900 flex items-center gap-2">
          <Plus className="w-5 h-5 text-orange-500" /> Criar perfil
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1 text-xs font-bold text-gray-600">
            Nome
            <input value={name} onChange={e => setName(e.target.value)} required maxLength={120}
              placeholder="Ex.: Maria Silva" className={inputClass} autoComplete="off" />
          </label>
          <label className="space-y-1 text-xs font-bold text-gray-600">
            E-mail (login)
            <input value={email} onChange={e => setEmail(e.target.value)} required type="email" maxLength={254}
              placeholder="maria@exemplo.com" className={inputClass} autoComplete="off" />
          </label>
          <label className="space-y-1 text-xs font-bold text-gray-600">
            Senha inicial (mínimo 6 caracteres)
            <input value={password} onChange={e => setPassword(e.target.value)} required type="text" minLength={6}
              placeholder="Senha que você vai passar para a pessoa" className={inputClass} autoComplete="new-password" />
          </label>
          <label className="space-y-1 text-xs font-bold text-gray-600">
            Papel
            <select value={role} onChange={e => setRole(e.target.value as StaffRole)} className={inputClass}>
              <option value="atendente">Atendente</option>
              <option value="gerente">Gerente</option>
              <option value="admin">Administrador</option>
            </select>
          </label>
        </div>
        <p className="text-xs text-gray-500">{ROLE_HELP[role]}</p>
        <button
          type="submit"
          disabled={busy || available === false}
          className="bg-orange-500 hover:bg-orange-600 text-white font-extrabold px-4 py-2.5 rounded-2xl text-sm shadow-md transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
        >
          {busy ? 'Aguarde...' : 'Criar perfil'}
        </button>
      </form>

      <div className={`${cardClass} space-y-3`}>
        <h3 className="font-black text-gray-900">Equipe atual</h3>
        {available === null && <p className="text-sm text-gray-500">Carregando equipe…</p>}
        {available !== null && profiles.length === 0 && (
          <p className="text-sm text-gray-500">Nenhum perfil encontrado.</p>
        )}
        <ul className="divide-y divide-gray-100">
          {profiles.map(profile => (
            <li key={profile.userId} className="py-3 flex flex-wrap items-center gap-3">
              <div className="flex-1 min-w-[180px]">
                <p className="font-extrabold text-gray-900 text-sm">
                  {profile.name}
                  {profile.isSelf && <span className="ml-2 text-[10px] bg-blue-100 text-blue-700 font-black px-2 py-0.5 rounded-full">VOCÊ</span>}
                  {!profile.active && <span className="ml-2 text-[10px] bg-red-100 text-red-700 font-black px-2 py-0.5 rounded-full">DESATIVADO</span>}
                </p>
                <p className="text-xs text-gray-500">{profile.email || 'e-mail não localizado'}</p>
              </div>
              <select
                value={profile.role}
                disabled={busy || available === false || profile.isSelf}
                onChange={e => handleRole(profile, e.target.value as StaffRole)}
                className="bg-white border border-gray-300 px-2 py-1.5 rounded-xl text-sm font-bold text-gray-900 outline-none disabled:opacity-50"
                aria-label={`Papel de ${profile.name}`}
              >
                <option value="atendente">Atendente</option>
                <option value="gerente">Gerente</option>
                <option value="admin">Administrador</option>
              </select>
              <button
                type="button"
                disabled={busy || available === false || profile.isSelf}
                onClick={() => handleToggleActive(profile)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {profile.active ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                {profile.active ? 'Desativar' : 'Reativar'}
              </button>
              <button
                type="button"
                disabled={busy || available === false || profile.isSelf}
                onClick={() => handleRemove(profile)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <Trash2 className="w-4 h-4" /> Remover
              </button>
            </li>
          ))}
        </ul>
        <p className="text-xs text-gray-500">
          Remover tira só o acesso à equipe: a conta continua como cliente comum.
          Não dá para remover, rebaixar ou desativar você mesmo nem o último administrador.
        </p>
      </div>
    </div>
  );
};
