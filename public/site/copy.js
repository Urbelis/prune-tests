const installPrompt = document.querySelector('#install-prompt');
const prompt = installPrompt.textContent;
const firstLine = prompt.split('\n')[0];

for (const button of document.querySelectorAll('[data-copy-prompt]')) {
  const box = button.parentElement;
  const status = box.querySelector('[role="status"]');
  const label = button.querySelector('.copy-label');
  const preview = button.querySelector('.prompt-preview');
  const manual = box.querySelector('.manual-prompt');
  let reset;

  function resetFeedback() {
    if (preview) {
      preview.textContent = firstLine;
      label.textContent = 'Copy prompt';
      delete button.dataset.copied;
    }
    status.textContent = '';
  }

  resetFeedback();
  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      const selected = manual || installPrompt;
      if (manual) {
        manual.textContent = prompt;
        manual.hidden = false;
        manual.focus({ preventScroll: true });
      }
      const range = document.createRange();
      range.selectNodeContents(selected);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      clearTimeout(reset);
      resetFeedback();
      status.textContent = 'Prompt selected. Copy it with your device.';
      return;
    }

    if (manual) manual.hidden = true;
    if (preview) preview.textContent = 'Paste into your agent';
    button.dataset.copied = '';
    label.textContent = 'Copied';
    status.textContent = 'Prompt copied. Paste it into your coding agent.';
    clearTimeout(reset);
    reset = setTimeout(() => {
      clearTimeout(reset);
      resetFeedback();
      status.textContent = '';
    }, 2700);
  });
}
