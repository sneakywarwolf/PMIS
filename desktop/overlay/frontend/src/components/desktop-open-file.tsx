'use client';

// Desktop edition only, on the Projects page: a .pmisproject file opened from the file manager goes into Import Project.
import { useEffect } from 'react';

export function DesktopOpenFile() {
  useEffect(() => {
    const bridge = (window as any).pmisDesktop;
    if (!bridge?.takeOpenedFile) return;

    const take = async () => {
      const file = await bridge.takeOpenedFile();
      if (!file) return;
      // The Import Project button's own file field, so that opening a file and choosing it behave the same.
      for (let attempt = 0; attempt < 40; attempt++) {
        const input = document.querySelector<HTMLInputElement>('input[type="file"][accept=".pmisproject"]');
        if (input) {
          const chosen = new DataTransfer();
          chosen.items.add(new File([file.bytes], file.name));
          input.files = chosen.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          return;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      (window as any).pmisToast?.(`${file.name} could not be opened here. Use Import Project.`, 'error');
    };

    take().catch(() => {});
    return bridge.onOpenFile(() => take().catch(() => {}));
  }, []);
  return null;
}
