import { create } from 'zustand';
import { words } from '../lib/ipc';

export interface Message {
  title: string;
  text: string;
  ok: string;
  /** Left out for a message that only has to be read. */
  cancel?: string;
  danger?: boolean;
  done: (yes: boolean) => void;
}

interface MessageState {
  list: Message[];
  answer: (yes: boolean) => void;
}

/** Messages wait their turn: the first one is on screen. */
export const useMessageStore = create<MessageState>((set, get) => ({
  list: [],
  answer: (yes) => {
    const [first, ...rest] = get().list;
    if (!first) return;
    set({ list: rest });
    first.done(yes);
  },
}));

const ask = (m: Omit<Message, 'done'>): Promise<boolean> =>
  new Promise((done) =>
    useMessageStore.setState((s) => ({
      list: [...s.list, { ...m, title: words(m.title), text: words(m.text), ok: words(m.ok), done }],
    })),
  );

export const say = (title: string, text: string): Promise<boolean> => ask({ title, text, ok: 'OK' });

export const sure = (title: string, text: string, ok: string, danger = false): Promise<boolean> =>
  ask({ title, text, ok, cancel: 'Cancel', danger });
