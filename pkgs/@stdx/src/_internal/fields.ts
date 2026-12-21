export type Args<P> = keyof P extends never ? [] : {} extends P ? [props?: P] : [props: P];

export function defineFields(target: object, props?: object, nativeError = false) {
  if (!props) return;
  for (const key of Reflect.ownKeys(props)) {
    if (nativeError && (key === "message" || key === "cause")) continue;
    if (key in target) throw new TypeError(`Reserved property: ${String(key)}`);
    Object.defineProperty(target, key, { value: Reflect.get(props, key), enumerable: true });
  }
}

export function keys(value: object) {
  return Reflect.ownKeys(value).filter(key =>
    Object.prototype.propertyIsEnumerable.call(value, key)
  );
}

export function structural(value: object) {
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype || Array.isArray(value);
}
