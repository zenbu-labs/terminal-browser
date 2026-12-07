const CANCELABLE = Symbol("pixel.cancelable");

type Marked = { [CANCELABLE]?: readonly string[] | true };

export function cancelable<E>(handler: (event: E) => void, keys?: readonly string[]): (event: E) => void {
  (handler as typeof handler & Marked)[CANCELABLE] = keys ?? true;
  return handler;
}

export function isCancelable(handler: unknown): boolean {
  return typeof handler === "function" && (handler as Marked)[CANCELABLE] !== undefined;
}

export function cancelKeys(handler: unknown): readonly string[] | null {
  const keys = typeof handler === "function" ? (handler as Marked)[CANCELABLE] : undefined;
  return Array.isArray(keys) ? keys : null;
}

export interface PropagatingEvent {
  readonly defaultPrevented: boolean;
  stopPropagation(): void;
  preventDefault(): void;
}

export class EventState implements PropagatingEvent {
  defaultPrevented = false;
  propagationStopped = false;
  handlerCancelable = false;

  stopPropagation() {
    this.propagationStopped = true;
  }

  preventDefault() {
    if (this.handlerCancelable) this.defaultPrevented = true;
  }
}

export function propagatingEvent<T extends object>(payload: T): T & EventState {
  return Object.assign(new EventState(), payload);
}

export function propagate<E extends EventState>(
  props: Map<number, Record<string, unknown>> | undefined,
  nodes: readonly number[],
  name: string,
  event: E,
  atNode?: (index: number) => void,
): E {
  const call = (index: number, handlerName: string) => {
    const handler = props?.get(nodes[index])?.[handlerName];
    if (typeof handler !== "function") return;
    atNode?.(index);
    event.handlerCancelable = isCancelable(handler);
    handler(event);
    event.handlerCancelable = false;
  };
  for (let i = nodes.length - 1; i >= 0 && !event.propagationStopped; i--) call(i, `${name}Capture`);
  for (let i = 0; i < nodes.length && !event.propagationStopped; i++) call(i, name);
  return event;
}
