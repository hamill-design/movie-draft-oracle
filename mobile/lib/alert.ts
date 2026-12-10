// Our own version of React Native's Alert.alert (same arguments), so pop-ups look like Movie Drafter instead of
// the phone's system dialog. components/AlertHost draws them; one shows at a time and the rest wait their turn.

export type AlertButton = { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void };
export type AlertRequest = { id: number; title: string; message?: string; buttons: AlertButton[] };

let queue: AlertRequest[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export function showAlert(title: string, message?: string, buttons?: AlertButton[]) {
  queue = [...queue, { id: nextId++, title, message, buttons: buttons?.length ? buttons : [{ text: "OK" }] }];
  changed();
}

export const currentAlert = () => queue[0] ?? null;

export function dismissAlert(id: number) {
  queue = queue.filter((a) => a.id !== id);
  changed();
}

export function subscribeToAlerts(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
