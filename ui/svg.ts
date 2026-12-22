export function svgElement(tag: string, attributes: Record<string, string | number>, content?: string): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value));
  if (content != null) el.textContent = content;
  return el;
}
