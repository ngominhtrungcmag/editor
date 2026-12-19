import { offset } from './cycle.js';
const require = 1;
const module = 2;
const exports = 3;
export const helper = () => offset + require + module + exports - 5;
