'use client';

// Desktop edition only: keyboard shortcuts, and files dragged onto a page go to its upload box.
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

const say = (message: string, type = 'info') => (window as any).pmisToast?.(message, type);
const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;

const accepts = (input: HTMLInputElement, file: File) => {
  const wanted = input.accept.split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
  return wanted.length === 0 || wanted.some((a) => (a.startsWith('.') ? file.name.toLowerCase().endsWith(a) : file.type.startsWith(a.replace('*', ''))));
};

function drop(event: DragEvent) {
  const files = Array.from(event.dataTransfer?.files ?? []);
  // Dropped straight onto a file box: the browser already handles that.
  if (!files.length || (event.target as Element)?.closest?.('input[type=file]')) return;
  event.preventDefault();
  let inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[type=file]')).filter((i) => !i.disabled && files.every((f) => accepts(i, f)));
  // An open dialog takes precedence over the page behind it.
  const inDialog = inputs.filter((i) => i.closest('[role=dialog], .fixed.inset-0'));
  if (inDialog.length) inputs = inDialog;
  if (!inputs.length) return say('Nothing on this page accepts that file.', 'error');
  if (inputs.length > 1) return say('Drop the file onto the upload box you want.');
  const [input] = inputs;
  const transfer = new DataTransfer();
  for (const file of input.multiple ? files : files.slice(0, 1)) transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  say(`${input.multiple ? `${files.length} file(s)` : files[0].name} added`);
}

function save() {
  const form = (document.activeElement as HTMLElement | null)?.closest('form');
  if (form) return form.requestSubmit();
  const buttons = Array.from(document.querySelectorAll('button')).filter((b) => /^save\b/i.test(b.textContent?.trim() ?? '') && !b.disabled && visible(b));
  if (buttons.length === 1) buttons[0].click();
  else if (buttons.length > 1) say('Several things can be saved here: click the Save button you mean.');
}

export function DesktopShortcuts() {
  const router = useRouter();

  useEffect(() => {
    // Asks first when something typed on the page is not saved.
    const leave = (go: () => void) => ((window as any).pmisLeave ?? ((g: () => void) => g()))(go);
    const over = (event: DragEvent) => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); };
    const key = (event: KeyboardEvent) => {
      const name = event.key.toLowerCase();
      if (event.altKey && name === 'arrowleft') { event.preventDefault(); leave(() => router.back()); return; }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (name === 'n' && event.shiftKey) leave(() => router.push('/dashboard/projects/new'));
      else if (name === 's' && !event.shiftKey) save();
      else if (name === 'r' && !event.shiftKey) leave(() => router.push('/dashboard/reports'));
      else if (name === 'f' && !event.shiftKey) {
        const search = Array.from(document.querySelectorAll<HTMLInputElement>('input[type=search], input[placeholder*="earch"]')).find(visible);
        if (!search) return;
        search.focus();
        search.select();
      } else return;
      event.preventDefault();
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      window.removeEventListener('keydown', key);
    };
  }, [router]);

  return null;
}
