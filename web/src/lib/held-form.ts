type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export interface HeldForm {
  changed: () => boolean;
  read: () => string[];
  settle: (values?: string[]) => void;
  write: (values: string[]) => void;
}

const isTick = (c: Control): c is HTMLInputElement => c.type === "checkbox";

export function heldForm(ids: readonly string[]): HeldForm {
  let saved: string[] = [];
  const controls = (): Control[] => {
    const found = ids.map((id) => document.getElementById(id) as Control | null);
    return found.every((c) => c !== null) ? found : [];
  };
  const read = () => controls().map((c) => (isTick(c) ? String(c.checked) : c.value));
  return {
    read,
    changed: () => read().some((v, i) => v !== saved[i]),
    settle: (values = read()) => {
      saved = values;
    },
    write: (values) => {
      controls().forEach((c, i) => {
        if (isTick(c)) c.checked = values[i] === "true";
        else c.value = values[i];
        c.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
  };
}

export function repaintForms(forms: readonly HeldForm[], paint: () => void): void {
  const typed = forms.map((f) => (f.changed() ? f.read() : null));
  paint();
  forms.forEach((f, i) => {
    f.settle();
    const values = typed[i];
    if (values) f.write(values);
  });
}
