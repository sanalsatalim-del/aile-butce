/** Turkish-insensitive comparison: "MIGROS" prints with a dotted or dotless I, so letters are folded first. */
export const fold = (s: string) =>
  s.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD').replace(/\p{M}/gu, '');
