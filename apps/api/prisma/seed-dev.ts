import { NestFactory } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { CareSearchMapper } from '../src/search/indexes/care-search.mapper';
import { MeiliService } from '../src/search/meili/meili.service';
import { PrismaService } from '../src/prisma/prisma.service';

async function seed() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    abortOnError: false,
  });

  try {
    const prisma = app.get(PrismaService);
    const meili = app.get(MeiliService);
    const specialty = await prisma.specialty.upsert({
      where: { name: 'Cardiology' },
      create: { name: 'Cardiology' },
      update: {},
    });

    const users = [
      {
        fullName: 'Demo Patient',
        mobile: '+12025550101',
        role: UserRole.PATIENT,
      },
      {
        fullName: 'Dr. Morgan Demo',
        mobile: '+12025550102',
        role: UserRole.DOCTOR,
      },
      { fullName: 'Demo Admin', mobile: '+12025550103', role: UserRole.ADMIN },
    ];
    const [, doctor] = await prisma.$transaction(
      users.map((user) =>
        prisma.user.upsert({
          where: { mobile: user.mobile },
          create: { ...user, isVerified: true },
          update: {},
        }),
      ),
    );
    if (doctor.role !== UserRole.DOCTOR) {
      throw new Error(
        'The development fixture phone number belongs to a non-doctor account.',
      );
    }

    const profile = await prisma.doctorProfile.upsert({
      where: { userId: doctor.id },
      create: {
        userId: doctor.id,
        specialtyId: specialty.id,
        hospitalName: 'Demo Clinic',
        workingHours: 'Mon–Fri, 09:00–17:00',
        experience: 8,
        consultationFee: 50,
      },
      update: {},
      include: { user: true, specialty: true },
    });
    await prisma.doctorProfile.updateMany({
      where: { id: profile.id, hospitalName: 'Demo Clinic', about: null },
      data: {
        about:
          'Dr. Morgan Demo is a cardiologist at Demo Clinic. This sample profile includes clinic hours, consultation fees, and patient reviews.',
      },
    });

    const directoryFixtures = [
      {
        mobile: '+12025550111',
        fullName: 'Dr. Lina Hassan',
        specialty: 'Dermatology',
        hospitalName: 'Garden Medical Center',
        workingHours: 'Mon–Thu, 10:00–16:00',
        experience: 12,
        consultationFee: 65,
      },
      {
        mobile: '+12025550112',
        fullName: 'Dr. Omar Saleh',
        specialty: 'General Practice',
        hospitalName: 'Cedar Health Clinic',
        workingHours: 'Sun–Thu, 09:00–15:00',
        experience: 10,
        consultationFee: 45,
      },
      {
        mobile: '+12025550113',
        fullName: 'Dr. Maya Ali',
        specialty: 'Pediatrics',
        hospitalName: 'River Family Clinic',
        workingHours: 'Mon–Fri, 10:00–18:00',
        experience: 7,
        consultationFee: 55,
      },
      {
        mobile: '+12025550114',
        fullName: 'Dr. Nour Samir',
        specialty: 'Cardiology',
        hospitalName: 'Cedar Health Clinic',
        workingHours: 'Tue–Sat, 11:00–17:00',
        experience: 11,
        consultationFee: 70,
      },
      {
        mobile: '+12025550115',
        fullName: 'Dr. Karim Amin',
        specialty: 'Neurology',
        hospitalName: 'Garden Medical Center',
        workingHours: 'Mon–Thu, 08:00–14:00',
        experience: 14,
        consultationFee: 80,
      },
    ];
    const profiles = [profile];
    for (const {
      mobile,
      fullName,
      specialty: name,
      ...clinic
    } of directoryFixtures) {
      const [account, category] = await prisma.$transaction([
        prisma.user.upsert({
          where: { mobile },
          create: { mobile, fullName, role: UserRole.DOCTOR, isVerified: true },
          update: {},
        }),
        prisma.specialty.upsert({
          where: { name },
          create: { name },
          update: {},
        }),
      ]);
      if (account.role !== UserRole.DOCTOR || account.fullName !== fullName) {
        throw new Error(
          'A development fixture phone number belongs to another account.',
        );
      }
      profiles.push(
        await prisma.doctorProfile.upsert({
          where: { userId: account.id },
          create: {
            ...clinic,
            userId: account.id,
            specialtyId: category.id,
            about: `${fullName} is a ${name.toLowerCase()} specialist at ${clinic.hospitalName}. This is a sample profile for the Cure demo.`,
          },
          update: {},
          include: { user: true, specialty: true },
        }),
      );
    }

    const categories = new Map(
      profiles.map(({ specialty: category }) => [category.id, category]),
    );
    const firstDay = new Date();
    firstDay.setUTCHours(8, 0, 0, 0);
    firstDay.setUTCDate(firstDay.getUTCDate() + 1);
    const halfHour = 30 * 60_000;
    await prisma.appointmentSlot.createMany({
      data: profiles.flatMap((doctor) =>
        Array.from({ length: 12 }, (_, index) => {
          const start =
            firstDay.getTime() +
            Math.floor(index / 4) * 86_400_000 +
            (index % 4) * halfHour;
          return {
            doctorProfileId: doctor.id,
            startsAt: new Date(start),
            endsAt: new Date(start + halfHour),
          };
        }),
      ),
      skipDuplicates: true,
    });
    const task = await meili
      .getIndex()
      .addDocuments([
        ...Array.from(categories.values(), (category) =>
          CareSearchMapper.specialtyToDocument(category),
        ),
        ...profiles.map((doctor) => CareSearchMapper.doctorToDocument(doctor)),
      ]);
    await meili.waitForTask(task.taskUid);
    console.log('Development accounts and the search directory are ready.');
  } finally {
    await app.close();
  }
}

seed().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
