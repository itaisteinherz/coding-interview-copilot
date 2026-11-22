/**
Small text helpers shared by the panel, the History page and the page bridge.
*/
export const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
export const lineCount = (code: string) => code.split('\n').length;
