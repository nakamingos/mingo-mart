/**
 * Whether the screen has a pointer that can rest on things (a mouse or trackpad). On touch screens a
 * tap sends mouse events too, so hover cards would flash up just before the tap follows its link.
 */
export function canHover(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(hover: hover) and (pointer: fine)').matches;
}
