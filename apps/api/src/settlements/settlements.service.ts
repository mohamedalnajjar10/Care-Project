import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SettlementEntryType, SettlementStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { SettlementsQueryDto } from './dto/settlements-query.dto';

type Tx = Prisma.TransactionClient;

const settlementEntrySelect = {
  id: true,
  paymentId: true,
  appointmentId: true,
  entryType: true,
  currency: true,
  grossDeltaMinor: true,
  refundDeltaMinor: true,
  retainedDeltaMinor: true,
  feeDeltaMinor: true,
  netDeltaMinor: true,
  occurredAt: true,
  createdAt: true,
} satisfies Prisma.SettlementLedgerEntrySelect;

const settlementSelect = {
  id: true,
  doctorProfileId: true,
  periodYear: true,
  periodMonth: true,
  currency: true,
  legacyMixedCurrency: true,
  grossMinor: true,
  refundedMinor: true,
  retainedMinor: true,
  platformFeeMinor: true,
  netPayoutMinor: true,
  status: true,
  payoutReference: true,
  approvedAt: true,
  paidAt: true,
  createdAt: true,
  updatedAt: true,
  doctorProfile: {
    select: {
      id: true,
      hospitalName: true,
      user: { select: { id: true, fullName: true } },
    },
  },
  entries: {
    select: settlementEntrySelect,
    orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }],
    take: 50,
  },
} satisfies Prisma.DoctorSettlementSelect;

type SettlementRow = Prisma.DoctorSettlementGetPayload<{
  select: typeof settlementSelect;
}>;

export function calculatePlatformFeeMinor(retainedMinor: number): number {
  return Math.round(retainedMinor * 0.03);
}

export function settlementPeriod(
  date: Date,
  timeZone = 'Africa/Cairo',
): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  return { year, month };
}

function formatMinor(minor: number): string {
  return (minor / 100).toFixed(2);
}

function serializeSettlement(row: SettlementRow) {
  return {
    ...row,
    grossAmount: formatMinor(row.grossMinor),
    refundedAmount: formatMinor(row.refundedMinor),
    retainedAmount: formatMinor(row.retainedMinor),
    platformFeeAmount: formatMinor(row.platformFeeMinor),
    netPayoutAmount: formatMinor(row.netPayoutMinor),
    entries: row.entries.map((entry) => ({
      ...entry,
      grossDeltaAmount: formatMinor(entry.grossDeltaMinor),
      refundDeltaAmount: formatMinor(entry.refundDeltaMinor),
      retainedDeltaAmount: formatMinor(entry.retainedDeltaMinor),
      feeDeltaAmount: formatMinor(entry.feeDeltaMinor),
      netDeltaAmount: formatMinor(entry.netDeltaMinor),
    })),
  };
}

@Injectable()
export class SettlementsService {
  constructor(private readonly prisma: PrismaService) {}

  private async ensureOpenSettlement(
    tx: Tx,
    doctorProfileId: string,
    currency: string,
    startYear: number,
    startMonth: number,
  ) {
    let year = startYear;
    let month = startMonth;
    for (let offset = 0; offset < 24; offset++) {
      const settlement = await tx.doctorSettlement.upsert({
        where: {
          doctorProfileId_periodYear_periodMonth_currency: {
            doctorProfileId,
            periodYear: year,
            periodMonth: month,
            currency,
          },
        },
        create: {
          doctorProfileId,
          periodYear: year,
          periodMonth: month,
          currency,
        },
        update: {},
        select: { id: true, status: true },
      });
      const [locked] = await tx.$queryRaw<
        {
          id: string;
          status: SettlementStatus;
          grossMinor: number;
          refundedMinor: number;
          retainedMinor: number;
          platformFeeMinor: number;
          netPayoutMinor: number;
        }[]
      >`SELECT id, status, grossMinor, refundedMinor, retainedMinor, platformFeeMinor, netPayoutMinor
        FROM DoctorSettlement WHERE id = ${settlement.id} FOR UPDATE`;
      if (locked && locked.status === SettlementStatus.DRAFT) {
        return locked;
      }
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    throw new ConflictException(
      'No open settlement period is available for this doctor.',
    );
  }

  async recordCaptureInTx(
    tx: Tx,
    input: {
      paymentId: string;
      appointmentId: string;
      doctorProfileId: string;
      clinicTimezone: string;
      currency: string;
      amountMinor: number;
      occurredAt: Date;
    },
  ) {
    const existing = await tx.settlementLedgerEntry.findUnique({
      where: {
        paymentId_entryType: {
          paymentId: input.paymentId,
          entryType: SettlementEntryType.CAPTURE,
        },
      },
      select: { id: true },
    });
    if (existing) return null;

    const { year, month } = settlementPeriod(
      input.occurredAt,
      input.clinicTimezone,
    );
    const current = await this.ensureOpenSettlement(
      tx,
      input.doctorProfileId,
      input.currency,
      year,
      month,
    );

    const nextGross = current.grossMinor + input.amountMinor;
    const nextRetained = nextGross - current.refundedMinor;
    const nextFee = calculatePlatformFeeMinor(nextRetained);
    const nextNet = nextRetained - nextFee;

    await tx.doctorSettlement.update({
      where: { id: current.id },
      data: {
        grossMinor: nextGross,
        retainedMinor: nextRetained,
        platformFeeMinor: nextFee,
        netPayoutMinor: nextNet,
      },
    });

    return tx.settlementLedgerEntry.create({
      data: {
        settlementId: current.id,
        doctorProfileId: input.doctorProfileId,
        paymentId: input.paymentId,
        appointmentId: input.appointmentId,
        entryType: SettlementEntryType.CAPTURE,
        currency: input.currency,
        grossDeltaMinor: input.amountMinor,
        refundDeltaMinor: 0,
        retainedDeltaMinor: input.amountMinor,
        feeDeltaMinor: nextFee - current.platformFeeMinor,
        netDeltaMinor: nextNet - current.netPayoutMinor,
        occurredAt: input.occurredAt,
      },
      select: settlementEntrySelect,
    });
  }

  async recordRefundInTx(
    tx: Tx,
    input: {
      paymentId: string;
      refundAmountMinor: number;
      occurredAt: Date;
    },
  ) {
    const existing = await tx.settlementLedgerEntry.findUnique({
      where: {
        paymentId_entryType: {
          paymentId: input.paymentId,
          entryType: SettlementEntryType.REFUND,
        },
      },
      select: { id: true },
    });
    if (existing) return null;

    const capture = await tx.settlementLedgerEntry.findUnique({
      where: {
        paymentId_entryType: {
          paymentId: input.paymentId,
          entryType: SettlementEntryType.CAPTURE,
        },
      },
      select: {
        settlementId: true,
        doctorProfileId: true,
        appointmentId: true,
        currency: true,
        settlement: {
          select: {
            id: true,
            status: true,
            doctorProfile: { select: { clinicTimezone: true } },
          },
        },
      },
    });
    if (!capture) return null;

    let target:
      | {
          id: string;
          status: SettlementStatus;
          grossMinor: number;
          refundedMinor: number;
          retainedMinor: number;
          platformFeeMinor: number;
          netPayoutMinor: number;
        }
      | undefined;

    if (capture.settlement.status === SettlementStatus.DRAFT) {
      const [locked] = await tx.$queryRaw<
        {
          id: string;
          status: SettlementStatus;
          grossMinor: number;
          refundedMinor: number;
          retainedMinor: number;
          platformFeeMinor: number;
          netPayoutMinor: number;
        }[]
      >`SELECT id, status, grossMinor, refundedMinor, retainedMinor, platformFeeMinor, netPayoutMinor
        FROM DoctorSettlement WHERE id = ${capture.settlementId} FOR UPDATE`;
      if (locked && locked.status === SettlementStatus.DRAFT) {
        target = locked;
      }
    }

    if (!target) {
      const { year, month } = settlementPeriod(
        input.occurredAt,
        capture.settlement.doctorProfile.clinicTimezone,
      );
      target = await this.ensureOpenSettlement(
        tx,
        capture.doctorProfileId,
        capture.currency,
        year,
        month,
      );
    }

    const nextRefunded = target.refundedMinor + input.refundAmountMinor;
    const nextRetained = target.grossMinor - nextRefunded;
    const nextFee = calculatePlatformFeeMinor(nextRetained);
    const nextNet = nextRetained - nextFee;

    await tx.doctorSettlement.update({
      where: { id: target.id },
      data: {
        refundedMinor: nextRefunded,
        retainedMinor: nextRetained,
        platformFeeMinor: nextFee,
        netPayoutMinor: nextNet,
      },
    });

    return tx.settlementLedgerEntry.create({
      data: {
        settlementId: target.id,
        doctorProfileId: capture.doctorProfileId,
        paymentId: input.paymentId,
        appointmentId: capture.appointmentId,
        entryType: SettlementEntryType.REFUND,
        currency: capture.currency,
        grossDeltaMinor: 0,
        refundDeltaMinor: input.refundAmountMinor,
        retainedDeltaMinor: -input.refundAmountMinor,
        feeDeltaMinor: nextFee - target.platformFeeMinor,
        netDeltaMinor: nextNet - target.netPayoutMinor,
        occurredAt: input.occurredAt,
      },
      select: settlementEntrySelect,
    });
  }

  async getDoctorSettlements(userId: string, query: SettlementsQueryDto) {
    const profile = await this.prisma.doctorProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) throw new NotFoundException('Doctor profile not found.');

    return this.listSettlements({ doctorProfileId: profile.id }, query);
  }

  listAdminSettlements(query: SettlementsQueryDto) {
    return this.listSettlements({}, query);
  }

  private async listSettlements(
    baseWhere: Prisma.DoctorSettlementWhereInput,
    query: SettlementsQueryDto,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const where: Prisma.DoctorSettlementWhereInput = {
      ...baseWhere,
      ...(query.year !== undefined ? { periodYear: query.year } : {}),
      ...(query.month !== undefined ? { periodMonth: query.month } : {}),
      ...(query.status !== undefined ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.doctorSettlement.findMany({
        where,
        select: settlementSelect,
        orderBy: [
          { periodYear: 'desc' },
          { periodMonth: 'desc' },
          { id: 'asc' },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.doctorSettlement.count({ where }),
    ]);

    return {
      data: rows.map(serializeSettlement),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async closeMonth(year: number, month: number) {
    const now = new Date();
    const result = await this.prisma.doctorSettlement.updateMany({
      where: {
        periodYear: year,
        periodMonth: month,
        status: SettlementStatus.DRAFT,
        legacyMixedCurrency: false,
      },
      data: {
        status: SettlementStatus.APPROVED,
        approvedAt: now,
      },
    });
    return { year, month, approvedCount: result.count };
  }

  async markPaid(settlementId: string, payoutReference: string) {
    const reference = payoutReference.trim();
    if (reference.length < 3 || reference.length > 128) {
      throw new BadRequestException(
        'Payout reference must be between 3 and 128 characters.',
      );
    }
    return this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.doctorSettlement.findUnique({
          where: { id: settlementId },
          select: { id: true, status: true, legacyMixedCurrency: true },
        });
        if (!existing) throw new NotFoundException('Settlement not found.');
        if (existing.status === SettlementStatus.PAID) {
          const paid = await tx.doctorSettlement.findUniqueOrThrow({
            where: { id: settlementId },
            select: settlementSelect,
          });
          if (paid.payoutReference === reference)
            return serializeSettlement(paid);
          throw new ConflictException({
            code: 'PAYOUT_REFERENCE_CONFLICT',
            message:
              'This settlement already has a different payout reference.',
          });
        }
        if (existing.legacyMixedCurrency) {
          throw new ConflictException({
            code: 'SETTLEMENT_CURRENCY_RECONCILIATION_REQUIRED',
            message:
              'This historical settlement needs currency reconciliation.',
          });
        }
        if (existing.status !== SettlementStatus.APPROVED) {
          throw new ConflictException({
            code: 'SETTLEMENT_NOT_APPROVED',
            message: 'Only approved monthly settlements can be marked as paid.',
          });
        }
        const now = new Date();
        const updated = await tx.doctorSettlement.updateMany({
          where: {
            id: settlementId,
            status: SettlementStatus.APPROVED,
            legacyMixedCurrency: false,
          },
          data: {
            status: SettlementStatus.PAID,
            payoutReference: reference,
            paidAt: now,
          },
        });
        if (updated.count !== 1) {
          const current = await tx.doctorSettlement.findUniqueOrThrow({
            where: { id: settlementId },
            select: settlementSelect,
          });
          if (
            current.status === SettlementStatus.PAID &&
            current.payoutReference === reference
          ) {
            return serializeSettlement(current);
          }
          throw new ConflictException({
            code: 'SETTLEMENT_CHANGED',
            message: 'Settlement status changed. Refresh and try again.',
          });
        }
        const row = await tx.doctorSettlement.findUniqueOrThrow({
          where: { id: settlementId },
          select: settlementSelect,
        });
        return serializeSettlement(row);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 8_000,
      },
    );
  }
}
