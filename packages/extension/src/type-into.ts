// A plain input's or textarea's value, through the prototype's setter so a framework watching
// the property sees the change, then the input event typing sends.
export function typeInto(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const view = field.ownerDocument.defaultView;
  const proto =
    field.tagName === "TEXTAREA"
      ? (view?.HTMLTextAreaElement.prototype ?? HTMLTextAreaElement.prototype)
      : (view?.HTMLInputElement.prototype ?? HTMLInputElement.prototype);
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  field.focus();
  if (setter === undefined) field.value = value;
  else setter.call(field, value);
  field.dispatchEvent(
    new (view?.InputEvent ?? InputEvent)("input", {
      bubbles: true,
      composed: true,
      inputType: "insertText",
      data: value,
    }),
  );
}
