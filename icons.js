// Small local SVG symbols; no network or icon runtime is needed.
const paths = {
  play: '<path d="m8 5 11 7-11 7z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  load: '<path d="M14 3h5v18H5V3h5M3 12h11m-4-4 4 4-4 4"/>',
  folder: '<path d="M3 7V4h6l2 3h10v13H3zM12 10v7m-3-3h6"/>',
  zip: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M12 3v10m-2 2h4v3h-4z"/>',
  file: '<path d="M14 2H5v20h14V7zM14 2v6h5M10 17v-5l5-1v5"/>',
  reconnect: '<path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5"/>',
  previous: '<path d="m14 5-7 7 7 7"/>',
  next: '<path d="m10 5 7 7-7 7"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3v1"/>',
  music: '<path d="M9 18V5l11-2v13M9 8l11-2"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="17" cy="16" rx="3" ry="2"/>',
};
export function icon(name) {
  return `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.alert}</svg>`;
}
export function iconButton(button, name, label) {
  button.type = 'button';
  button.classList.add('button', 'icon-button');
  button.innerHTML = icon(name);
  button.setAttribute('aria-label', label);
  button.title = label;
}
