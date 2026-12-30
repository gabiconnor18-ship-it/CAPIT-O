import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  clientAdminCouriersList, clientAdminCourierCreate,
  clientAdminCourierUpdate, clientAdminCourierRemove,
} from '../supabase';
import type { StaffRole } from '../supabase';
import { COURIER_VEHICLE_LABEL } from '../types';
import type { Courier, CourierVehicleType } from '../types';
import { formatCpf, isValidCpf, maskCpfInput, cpfDigits } from '../cpf';
import { AlertTriangle, Bike, Pencil, Plus, Search, Trash2, UserCheck, UserX, X } from 'lucide-react';

/**
 * Cadastro de motoboys (entregadores).
 * Gerente e administrador cadastram/editam; atendente só visualiza
 * (sem CPF nem chave PIX) para atribuir a entrega no PDV/Histórico.
 * O backend valida tudo de novo.
 */

const inputClass = "w-full bg-white border border-gray-300 px-3 py-2 rounded-xl text-sm text-gray-900 placeholder:text-gray-500 outline-none focus:ring-2 focus:ring-orange-400/40 focus:border-orange-400";
const cardClass = "bg-white p-4 sm:p-5 rounded-2xl border border-gray-200 shadow-xs";
const labelClass = "block text-[11px] font-extrabold uppercase tracking-wider text-gray-500 mb-1";

interface CourierForm {
  name: string;
  phone: string;
  cpf: string;
  plate: string;
  vehicleType: CourierVehicleType;
  pixKey: string;
  active: boolean;
  note: string;
}

const EMPTY_FORM: CourierForm = {
  name: '', phone: '', cpf: '', plate: '', vehicleType: 'moto',
  pixKey: '', active: true, note: '',
};

export const CouriersModule: React.FC<{ staffRole: StaffRole }> = ({ staffRole }) => {
  const canManage = staffRole === 'admin' || staffRole === 'gerente';
  const [available, setAvailable] = useState<boolean | null>(null);
  const [couriers, setCouriers] = useState<Courier[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<CourierForm>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await clientAdminCouriersList();
      setAvailable(data.available);
      setCouriers(data.couriers || []);
    } catch (err: any) {
      setError(err.message || 'Erro ao carregar os motoboys.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (action: () => Promise<{ couriers: Courier[] }>, okMsg: string) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const data = await action();
      setCouriers(data.couriers || []);
      setAvailable(true);
      setNotice(okMsg);
      return data;
    } catch (err: any) {
      setError(err.message || 'Não foi possível concluir. Tente de novo.');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return couriers;
    return couriers.filter(c =>
      [c.name, c.phone, c.plate, COURIER_VEHICLE_LABEL[c.vehicleType]]
        .join(' ').toLowerCase().includes(q));
  }, [couriers, search]);

  const startEdit = (courier: Courier) => {
    setEditingId(courier.id);
    setForm({
      name: courier.name,
      phone: courier.phone,
      cpf: courier.cpf ? maskCpfInput(courier.cpf) : '',
      plate: courier.plate,
      vehicleType: courier.vehicleType,
      pixKey: courier.pixKey || '',
      active: courier.active,
      note: courier.note,
    });
    setError('');
    setNotice('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.cpf.trim() && !isValidCpf(form.cpf)) {
      setError('CPF do motoboy inválido. Confira o número ou deixe em branco.');
      return;
    }
    const payload = {
      name: form.name.trim(),
      phone: form.phone.trim(),
      cpf: form.cpf.trim() ? cpfDigits(form.cpf) : '',
      plate: form.plate.trim().toUpperCase(),
      vehicleType: form.vehicleType,
      pixKey: form.pixKey.trim(),
      active: form.active,
      note: form.note.trim(),
    };
    const data = editingId
      ? await run(() => clientAdminCourierUpdate(editingId, payload), `Cadastro de ${payload.name} atualizado.`)
      : await run(() => clientAdminCourierCreate(payload), `Motoboy ${payload.name} cadastrado. Já pode atribuir nos pedidos de delivery.`);
    if (data) cancelEdit();
  };

  const handleToggleActive = (courier: Courier) => {
    void run(
      () => clientAdminCourierUpdate(courier.id, { active: !courier.active }),
      courier.active
        ? `${courier.name} ficou inativo e não aparece para novas entregas.`
        : `${courier.name} reativado para entregas.`
    );
  };

  const handleRemove = (courier: Courier) => {
    if (!window.confirm(`Excluir o cadastro de ${courier.name}? Os pedidos antigos continuam mostrando quem entregou.`)) return;
    void run(
      () => clientAdminCourierRemove(courier.id),
      `Cadastro de ${courier.name} excluído.`
    );
    if (editingId === courier.id) cancelEdit();
  };

  return (
    <div className="space-y-4">
      <div className={cardClass}>
        <h3 className="font-black text-gray-900 flex items-center gap-2">
          <Bike className="w-5 h-5 text-[#0B3D91]" /> Motoboys da loja
        </h3>
        <p className="mt-1 text-sm text-gray-600">
          Cadastre quem faz as entregas e atribua o motoboy no pedido de delivery
          (PDV ou Histórico). Nome, telefone e placa saem na comanda.
          {canManage
            ? ' CPF e chave PIX ficam só para gerente e administrador.'
            : ' Você visualiza a lista para atribuir; cadastro e edição são do gerente/administrador.'}
        </p>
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
            <AlertTriangle className="w-4 h-4" /> Motoboys ainda não ativados no banco
          </p>
          <p>
            Para cadastrar motoboys, execute o arquivo <strong>MOTOBOYS.sql</strong> no
            SQL Editor do Supabase (uma única vez) e volte aqui. Até lá, a loja
            continua funcionando normalmente, só sem atribuição de motoboy.
          </p>
        </div>
      )}

      {canManage && (
        <form onSubmit={handleSubmit} className={`${cardClass} space-y-3`}>
          <h3 className="font-black text-gray-900 flex items-center gap-2">
            {editingId ? <Pencil className="w-5 h-5 text-orange-500" /> : <Plus className="w-5 h-5 text-orange-500" />}
            {editingId ? 'Editar motoboy' : 'Cadastrar motoboy'}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass} htmlFor="courier-name">Nome *</label>
              <input id="courier-name" value={form.name} required maxLength={120}
                onChange={e => setForm({ ...form, name: e.target.value })}
                placeholder="Ex.: Carlos Entregas" className={inputClass} autoComplete="off" />
            </div>
            <div>
              <label className={labelClass} htmlFor="courier-phone">Telefone / WhatsApp</label>
              <input id="courier-phone" value={form.phone} maxLength={30} inputMode="tel"
                onChange={e => setForm({ ...form, phone: e.target.value })}
                placeholder="(11) 99999-9999" className={inputClass} autoComplete="off" />
            </div>
            <div>
              <label className={labelClass} htmlFor="courier-vehicle">Veículo</label>
              <select id="courier-vehicle" value={form.vehicleType}
                onChange={e => setForm({ ...form, vehicleType: e.target.value as CourierVehicleType })}
                className={inputClass}>
                <option value="moto">Moto</option>
                <option value="bike">Bike</option>
                <option value="carro">Carro</option>
              </select>
            </div>
            <div>
              <label className={labelClass} htmlFor="courier-plate">Placa</label>
              <input id="courier-plate" value={form.plate} maxLength={8}
                onChange={e => setForm({ ...form, plate: e.target.value.toUpperCase() })}
                placeholder="ABC1D23" className={inputClass} autoComplete="off" />
            </div>
            <div>
              <label className={labelClass} htmlFor="courier-cpf">CPF (opcional)</label>
              <input id="courier-cpf" value={form.cpf} maxLength={14} inputMode="numeric"
                onChange={e => setForm({ ...form, cpf: maskCpfInput(e.target.value) })}
                placeholder="000.000.000-00" className={inputClass} autoComplete="off" />
            </div>
            <div>
              <label className={labelClass} htmlFor="courier-pix">Chave PIX p/ pagamento (opcional)</label>
              <input id="courier-pix" value={form.pixKey} maxLength={140}
                onChange={e => setForm({ ...form, pixKey: e.target.value })}
                placeholder="CPF, telefone, e-mail ou chave aleatória" className={inputClass} autoComplete="off" />
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass} htmlFor="courier-note">Observação</label>
              <input id="courier-note" value={form.note} maxLength={500}
                onChange={e => setForm({ ...form, note: e.target.value })}
                placeholder="Ex.: trabalha de segunda a sábado, região central" className={inputClass} autoComplete="off" />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm font-bold text-gray-700 cursor-pointer">
            <input type="checkbox" checked={form.active}
              onChange={e => setForm({ ...form, active: e.target.checked })}
              className="h-5 w-5 accent-emerald-600 cursor-pointer" />
            Ativo (aparece para atribuir nas entregas)
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy || available === false}
              className="bg-orange-500 hover:bg-orange-600 text-white font-extrabold px-4 py-2.5 rounded-2xl text-sm shadow-md transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {busy ? 'Aguarde...' : editingId ? 'Salvar alterações' : 'Cadastrar motoboy'}
            </button>
            {editingId && (
              <button
                type="button" onClick={cancelEdit} disabled={busy}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-2xl text-sm font-extrabold border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50 cursor-pointer"
              >
                <X className="w-4 h-4" /> Cancelar edição
              </button>
            )}
          </div>
        </form>
      )}

      <div className={`${cardClass} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-black text-gray-900">
            Motoboys cadastrados ({couriers.filter(c => c.active).length} ativo{couriers.filter(c => c.active).length !== 1 ? 's' : ''})
          </h3>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Buscar nome, telefone ou placa"
              className={`${inputClass} pl-9`} aria-label="Buscar motoboy" />
          </div>
        </div>
        {available === null && <p className="text-sm text-gray-500">Carregando motoboys…</p>}
        {available !== null && visible.length === 0 && (
          <p className="text-sm text-gray-500">
            {couriers.length === 0
              ? 'Nenhum motoboy cadastrado ainda.'
              : 'Nenhum motoboy encontrado nessa busca.'}
          </p>
        )}
        <ul className="divide-y divide-gray-100">
          {visible.map(courier => (
            <li key={courier.id} className="py-3 flex flex-wrap items-center gap-3">
              <span className="w-10 h-10 bg-[#0B3D91]/10 rounded-2xl flex items-center justify-center shrink-0">
                <Bike className="w-5 h-5 text-[#0B3D91]" />
              </span>
              <div className="flex-1 min-w-[200px]">
                <p className="font-extrabold text-gray-900 text-sm">
                  {courier.name}
                  <span className="ml-2 text-[10px] bg-blue-100 text-blue-700 font-black px-2 py-0.5 rounded-full uppercase">
                    {COURIER_VEHICLE_LABEL[courier.vehicleType]}{courier.plate ? ` • ${courier.plate}` : ''}
                  </span>
                  {!courier.active && (
                    <span className="ml-2 text-[10px] bg-red-100 text-red-700 font-black px-2 py-0.5 rounded-full">INATIVO</span>
                  )}
                </p>
                <p className="text-xs text-gray-500">
                  {courier.phone || 'sem telefone'}
                  {canManage && courier.cpf ? ` • CPF ${formatCpf(courier.cpf)}` : ''}
                  {canManage && courier.pixKey ? ` • PIX: ${courier.pixKey}` : ''}
                </p>
                {courier.note && <p className="text-xs text-gray-500">{courier.note}</p>}
              </div>
              {canManage && (
                <>
                  <button
                    type="button" disabled={busy || available === false}
                    onClick={() => startEdit(courier)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Pencil className="w-4 h-4" /> Editar
                  </button>
                  <button
                    type="button" disabled={busy || available === false}
                    onClick={() => handleToggleActive(courier)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {courier.active ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                    {courier.active ? 'Desativar' : 'Reativar'}
                  </button>
                  <button
                    type="button" disabled={busy || available === false}
                    onClick={() => handleRemove(courier)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" /> Excluir
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
