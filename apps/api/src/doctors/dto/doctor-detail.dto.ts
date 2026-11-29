import { ApiProperty } from '@nestjs/swagger';

export class DoctorDetailDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  fullName: string;

  @ApiProperty({ type: String, nullable: true })
  avatar: string | null;

  @ApiProperty()
  specialty: string;

  @ApiProperty({ format: 'uuid' })
  specialtyId: string;

  @ApiProperty()
  hospitalName: string;

  @ApiProperty()
  workingHours: string;

  @ApiProperty()
  experience: number;

  @ApiProperty({ description: 'Decimal amount in the demo currency (USD)' })
  consultationFee: string;

  @ApiProperty()
  rating: number;

  @ApiProperty()
  reviewsCount: number;

  @ApiProperty({ type: String, nullable: true })
  about: string | null;

  @ApiProperty()
  isFavorite: boolean;
}
