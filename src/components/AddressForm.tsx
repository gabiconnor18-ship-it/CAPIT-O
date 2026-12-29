import React, { useRef, useState } from 'react';
import { DeliveryAddress } from '../types';
import { Loader2, MapPin, Save, X } from 'lucide-react';

export type AddressInput = Omit<DeliveryAddress, 'id'>;

const UF_LIST = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS',
  'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC',
  'SP', 'SE', 'TO',
];

export function maskCep(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
}

export function formatAddress(addr: DeliveryAddress): string {
  const line1 = [addr.street, addr.number].filter(Boolean).join(', ');
  const extra = [addr.complement, addr.neighborhood].filter(Boolean).join(' • ');
  const line2 = [addr.city && addr.state ? `${addr.city} - ${addr.state}` : addr.city || addr.state,
    addr.zipCode ? `CEP ${maskCep(addr.zipCode)}` : ''].filter(Boolean).join(' | ');
  return [line1, extra, line2].filter(Boolean).join(' — ');
}

const inputClass =
  'w-full bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-600 px-3 py-2.5 rounded-xl text-sm text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-gray-500 outline-none focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20';
const labelClass = 'text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-widest block mb-1.5';

interface AddressFormProps {
  initial?: DeliveryAddress | null;
  /** true quando é o primeiro endereço (vira principal automaticamente). */
  forceDefault?: boolean;
  submitLabel?: string;
  onSubmit: (data: AddressInput) => Promise<void>;
  onCancel: () => void;
}

export const AddressForm: React.FC<AddressFormProps> = ({
  initial,
  forceDefault = false,
  submitLabel,
  onSubmit,
  onCancel,
}) => {
  const [nickname, setNickname] = useState(initial?.nickname || '');
  const [zipCode, setZipCode] = useState(maskCep(initial?.zipCode || ''));
  const [street, setStreet] = useState(initial?.street || '');
  const [number, setNumber] = useState(initial?.number || '');
  const [complement, setComplement] = useState(initial?.complement || '');
  const [neighborhood, setNeighborhood] = useState(initial?.neighborhood || '');
  const [city, setCity] = useState(initial?.city || '');
  const [state, setState] = useState(initial?.state || '');
  const [isDefault, setIsDefault] = useState(forceDefault || !!initial?.isDefault);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [cepHint, setCepHint] = useState('');
  const [lookingUpCep, setLookingUpCep] = useState(false);
  const lastLookedUpCep = useRef('');

  const lookupCep = async (rawCep: string) => {
    const digits = rawCep.replace(/\D/g, '');
    if (digits.length !== 8 || digits === lastLookedUpCep.current) return;
    lastLookedUpCep.current = digits;
    setLookingUpCep(true);
    setCepHint('');
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(`https://viacep.com.br/ws/${digits}/json/`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) throw new Error('ViaCEP indisponível');
      const data = await res.json();
      if (data?.erro) {
        setCepHint('CEP não encontrado. Confira o número ou preencha o endereço manualmente.');
        return;
      }
      if (data.logradouro) setStreet(data.logradouro);
      if (data.bairro) setNeighborhood(data.bairro);
      if (data.localidade) setCity(data.localidade);
      if (data.uf) setState(data.uf);
      setCepHint('Endereço preenchido pelo CEP — confira e complete o número.');
    } catch {
      // Sem internet/serviço fora do ar: formulário continua manual.
      setCepHint('Não deu para buscar o CEP agora. Preencha o endereço manualmente.');
    } finally {
      setLookingUpCep(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const digits = zipCode.replace(/\D/g, '');
    if (digits.length !== 8) return setError('Informe um CEP válido com 8 dígitos.');
    if (!street.trim()) return setError('Informe a rua/avenida.');
    if (!number.trim()) return setError('Informe o número (ou "S/N" se não tiver).');
    if (!neighborhood.trim()) return setError('Informe o bairro.');
    if (!city.trim()) return setError('Informe a cidade.');
    if (!state) return setError('Selecione o estado (UF).');

    setSaving(true);
    try {
      await onSubmit({
        nickname: nickname.trim() || undefined,
        zipCode: maskCep(digits),
        street: street.trim(),
        number: number.trim(),
        complement: complement.trim() || undefined,
        neighborhood: neighborhood.trim(),
        city: city.trim(),
        state,
        isDefault: forceDefault || isDefault,
      });
    } catch (err: any) {
      setError(err?.message || 'Não foi possível salvar o endereço. Tente novamente.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3.5 text-left">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <label className={labelClass} htmlFor="addr-nickname">Apelido (opcional)</label>
          <input
            id="addr-nickname"
            type="text"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder="Casa, Trabalho..."
            maxLength={40}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="addr-cep">CEP *</label>
          <div className="relative">
            <input
              id="addr-cep"
              type="text"
              inputMode="numeric"
              autoComplete="postal-code"
              value={zipCode}
              onChange={(e) => {
                const masked = maskCep(e.target.value);
                setZipCode(masked);
                if (masked.replace(/\D/g, '').length === 8) lookupCep(masked);
              }}
              onBlur={() => lookupCep(zipCode)}
              placeholder="00000-000"
              className={inputClass}
            />
            {lookingUpCep && (
              <Loader2 className="w-4 h-4 animate-spin text-[#1565C0] absolute right-3 top-1/2 -translate-y-1/2" />
            )}
          </div>
          {cepHint && <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-1">{cepHint}</p>}
        </div>
        <div className="sm:col-span-2">
          <label className={labelClass} htmlFor="addr-street">Rua / Avenida *</label>
          <input
            id="addr-street"
            type="text"
            autoComplete="street-address"
            value={street}
            onChange={(e) => setStreet(e.target.value)}
            placeholder="Ex.: Rua das Flores"
            maxLength={200}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="addr-number">Número *</label>
          <input
            id="addr-number"
            type="text"
            value={number}
            onChange={(e) => setNumber(e.target.value)}
            placeholder="Ex.: 123 ou S/N"
            maxLength={30}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="addr-complement">Complemento (opcional)</label>
          <input
            id="addr-complement"
            type="text"
            value={complement}
            onChange={(e) => setComplement(e.target.value)}
            placeholder="Apto, bloco, referência..."
            maxLength={100}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="addr-neighborhood">Bairro *</label>
          <input
            id="addr-neighborhood"
            type="text"
            value={neighborhood}
            onChange={(e) => setNeighborhood(e.target.value)}
            placeholder="Ex.: Centro"
            maxLength={100}
            className={inputClass}
          />
        </div>
        <div className="grid grid-cols-[1fr_92px] gap-3">
          <div>
            <label className={labelClass} htmlFor="addr-city">Cidade *</label>
            <input
              id="addr-city"
              type="text"
              autoComplete="address-level2"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="Ex.: São Paulo"
              maxLength={100}
              className={inputClass}
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="addr-state">UF *</label>
            <select
              id="addr-state"
              value={state}
              onChange={(e) => setState(e.target.value)}
              className={inputClass}
            >
              <option value="">UF</option>
              {UF_LIST.map(uf => (
                <option key={uf} value={uf}>{uf}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <label className="flex items-center gap-2.5 text-xs font-semibold text-gray-700 dark:text-gray-200 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={forceDefault || isDefault}
          disabled={forceDefault}
          onChange={(e) => setIsDefault(e.target.checked)}
          className="w-4 h-4 accent-[#1565C0]"
        />
        <MapPin className="w-4 h-4 text-[#1565C0]" />
        {forceDefault
          ? 'Este será seu endereço principal de entrega'
          : 'Usar como endereço principal de entrega'}
      </label>

      {error && (
        <p className="text-[11px] text-red-600 dark:text-red-400 font-bold bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-900/40 rounded-xl p-2.5">
          {error}
        </p>
      )}

      <div className="flex gap-2.5 pt-1">
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="flex-1 sm:flex-none bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-100 font-semibold px-4 py-2.5 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-all active:scale-95 disabled:opacity-50"
        >
          <X className="w-4 h-4" />
          Cancelar
        </button>
        <button
          type="submit"
          disabled={saving}
          className="flex-1 bg-[#1565C0] hover:bg-[#1565C0]/90 disabled:opacity-50 text-white font-semibold px-5 py-2.5 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer shadow-xs transition-all active:scale-95"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          {saving ? 'Salvando...' : (submitLabel || (initial ? 'Salvar endereço' : 'Cadastrar endereço'))}
        </button>
      </div>
    </form>
  );
};
