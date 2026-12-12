export function showWorkspace(name, focus = false) {
  for (const tab of document.querySelectorAll('[role="tab"]')) {
    const selected = tab.dataset.workspace === name;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
    if (selected && focus) tab.focus();
  }
}
for (const tab of document.querySelectorAll('[role="tab"]')) {
  tab.addEventListener('click', () => showWorkspace(tab.dataset.workspace));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const name = event.key === 'Home' ? 'collection' : event.key === 'End' ? 'sources'
      : tab.dataset.workspace === 'collection' ? 'sources' : 'collection';
    showWorkspace(name, true);
  });
}
