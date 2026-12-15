type Scalar = bigint | number | string | undefined;

function compareScalars(a: Scalar, b: Scalar): number {
  if (a === b) return 0;
  // undefined last, as Array.prototype.sort does without a comparator
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  return a < b ? -1 : 1;
}

/**
 * Comparator for values or tuples read back from entities, so that an
 * assertion does not depend on the order getAll() returns. A plain `.sort()`
 * compares as strings, which puts 40n before 5n. Each column must hold one
 * type; tuples are compared column by column.
 */
export function byValue<T extends Scalar | readonly Scalar[]>(a: T, b: T): number {
  if (!Array.isArray(a) || !Array.isArray(b)) return compareScalars(a as Scalar, b as Scalar);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const order = compareScalars(a[i] as Scalar, b[i] as Scalar);
    if (order !== 0) return order;
  }
  return 0;
}
