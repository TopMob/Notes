import { escapeHtml } from '../../utils/html';
import { convertPowersToSuperscript } from '../../utils/mathText';

// Keep generated KaTeX markup and ephemeral image URLs out of saved drafts.
// Only transform literal text on blur, never attributes or the active caret.
export function editorHTML(content: HTMLElement, finish = false): string {
  const raw = content.innerHTML;
  const convert = finish && (raw.includes('$') || raw.includes('^'));
  if (!convert && !raw.includes('data-asset-id') && !raw.includes('data-latex')) return raw;
  const copy = content.cloneNode(true) as HTMLElement;
  for (const img of copy.querySelectorAll('img[data-asset-id]')) img.removeAttribute('src');
  for (const formula of copy.querySelectorAll('.katex-rendered-block[data-latex]')) {
    formula.textContent = '$' + formula.getAttribute('data-latex') + '$';
  }
  if (convert) {
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.closest('[data-latex], code, pre, sup, sub') && /[$^]/.test(node.nodeValue || '')) {
        nodes.push(node as Text);
      }
    }
    for (const node of nodes) {
      const parts = node.data.split(/\$([^$\r\n]+)\$/);
      const fragment = document.createDocumentFragment();
      parts.forEach((value, i) => {
        if (i % 2) {
          const formula = document.createElement('span');
          formula.className = 'katex-rendered-block';
          formula.dataset.latex = value;
          formula.textContent = '$' + value + '$';
          fragment.append(formula);
        } else if (value.includes('^')) {
          const template = document.createElement('template');
          template.innerHTML = convertPowersToSuperscript(escapeHtml(value));
          fragment.append(template.content);
        } else {
          fragment.append(value);
        }
      });
      node.replaceWith(fragment);
    }
  }
  return copy.innerHTML;
}
