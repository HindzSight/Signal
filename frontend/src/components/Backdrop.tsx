/**
 * The scene behind the page. Liquid Glass bends what is painted behind it,
 * and it reads only real elements with plain gradients: not ::before/::after,
 * CSS filters or masks. So the colour lives here, as fixed gradient layers,
 * rather than in pseudo-elements.
 */
export function Backdrop() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      <div className="backdrop-beacon" />
      <div className="backdrop-ember" />
      <div className="backdrop-tide" />
      <div className="grid-field" />
    </div>
  );
}
