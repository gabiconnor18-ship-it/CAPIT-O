/** CPF na nota: máscara, formatação e validação (dígitos verificadores). */

export const cpfDigits = (value: string) => value.replace(/\D/g, '').slice(0, 11);

export function formatCpf(value: string): string {
  const d = cpfDigits(value);
  if (d.length !== 11) return value;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

/** Máscara enquanto digita: 000.000.000-00 */
export function maskCpfInput(value: string): string {
  const d = cpfDigits(value);
  const parts = [d.slice(0, 3), d.slice(3, 6), d.slice(6, 9), d.slice(9, 11)].filter(Boolean);
  if (parts.length <= 3) return parts.join('.');
  return `${parts.slice(0, 3).join('.')}-${parts[3]}`;
}

export function isValidCpf(value: string): boolean {
  const d = cpfDigits(value);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const check = (length: number) => {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += Number(d[i]) * (length + 1 - i);
    const rest = (sum * 10) % 11;
    return (rest === 10 ? 0 : rest) === Number(d[length]);
  };
  return check(9) && check(10);
}
