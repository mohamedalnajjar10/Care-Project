import { Prisma } from '@prisma/client';

export function minorUnits(amount: Prisma.Decimal) {
  return amount.mul(100).toNumber();
}

export function refundAmount(amount: Prisma.Decimal, percent: 70 | 100) {
  return amount
    .mul(percent)
    .div(100)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}
