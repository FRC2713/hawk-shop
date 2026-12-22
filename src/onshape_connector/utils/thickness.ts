const INCHES_PER_METER = 1 / 0.0254;

/**
 * The thickness in inches of the flat plate that has these mass properties.
 *
 * Onshape reports no thickness, and its bounding box is loose and follows the
 * model's axes. Mass spread across a plate of thickness t has variance t²/12,
 * whatever the outline, the holes through it or the way it faces, and the
 * principal moments give that variance: the two smaller less the largest, over
 * twice the mass. For a shape that isn't flat (a tube, a block, a bent
 * bracket) the result is roughly its smallest overall dimension.
 */
export function thicknessFromInertia(body: {
  hasMass?: boolean;
  mass?: number[];
  principalInertia?: number[];
}): number | undefined {
  const mass = body.mass?.[0];
  const moments = body.principalInertia?.slice(0, 3).sort((a, b) => a - b);
  if (body.hasMass === false || !mass || moments?.length !== 3) return;
  const [a, b, c] = moments as [number, number, number];
  const thickness = Math.sqrt((6 * (a + b - c)) / mass) * INCHES_PER_METER;
  return thickness > 0 ? thickness : undefined;
}
