// Blanks in a library prompt: {{name}}, listed in order of first use. A value replaces every use of its name.
const BLANK = /\{\{\s*([\w .-]{1,40}?)\s*\}\}/g;
export const blanks = body => [...new Set([...String(body).matchAll(BLANK)].map(m => m[1]))];
export const fill = (body, values) => String(body).replace(BLANK, (all, name) => (Object.hasOwn(values, name) ? values[name] : all));
