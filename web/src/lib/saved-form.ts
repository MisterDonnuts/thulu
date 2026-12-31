export interface SavedForm<T> {
  ready: () => boolean;
  dirty: () => boolean;
  mark: (value?: T) => void;
}

export function savedForm<T>(read: () => T): SavedForm<T> {
  let saved: string | null = null;
  return {
    ready: () => saved !== null,
    dirty: () => saved !== null && JSON.stringify(read()) !== saved,
    mark: (value = read()) => {
      saved = JSON.stringify(value);
    },
  };
}
