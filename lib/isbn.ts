export function canonicalIsbn(raw: string): string | null {
  const value = raw.replace(/[\s-]/g, "").toUpperCase();
  if (/^\d{9}[\dX]$/.test(value)) {
    const sum = [...value].reduce((total, char, i) => total + (char === "X" ? 10 : Number(char)) * (10 - i), 0);
    if (sum % 11 !== 0) return null;
    const prefix = `978${value.slice(0, 9)}`;
    const sum13 = [...prefix].reduce((total, char, i) => total + Number(char) * (i % 2 ? 3 : 1), 0);
    return `${prefix}${(10 - sum13 % 10) % 10}`;
  }
  if (!/^(978|979)\d{10}$/.test(value)) return null;
  const sum = [...value].reduce((total, char, i) => total + Number(char) * (i % 2 ? 3 : 1), 0);
  return sum % 10 === 0 ? value : null;
}
