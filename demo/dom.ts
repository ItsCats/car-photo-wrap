export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const say = (text: string) => {
  $('status').textContent = text;
};
/** Lets the page show what was just said before heavy work starts. */
export const breathe = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
