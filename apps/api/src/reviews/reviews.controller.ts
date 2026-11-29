import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { Role } from '../common/enums/role.enum';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { CreateReviewDto } from './dto/create-review.dto';
import { ReviewsService } from './reviews.service';

type Actor = { id: string };

@ApiTags('Reviews')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Post()
  @Roles(Role.PATIENT)
  @ApiOperation({
    summary: 'Create or update your review of a completed visit',
  })
  createOrUpdateReview(
    @CurrentUser() user: Actor,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviewsService.createOrUpdateReview(user.id, dto);
  }

  @Get('doctor/:doctorProfileId')
  @ApiOperation({ summary: 'List reviews for a doctor' })
  getDoctorReviews(
    @Param('doctorProfileId', ParseUUIDPipe) doctorProfileId: string,
    @Query() { page, limit }: PaginationQueryDto,
  ) {
    return this.reviewsService.getDoctorReviews(doctorProfileId, page, limit);
  }

  @Get('my-reviews')
  @Roles(Role.PATIENT)
  @ApiOperation({ summary: 'List your reviews' })
  getMyReviews(@CurrentUser() user: Actor) {
    return this.reviewsService.getPatientReviews(user.id);
  }

  @Delete(':id')
  @Roles(Role.PATIENT)
  @ApiOperation({ summary: 'Delete your review' })
  deleteReview(
    @CurrentUser() user: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reviewsService.deleteReview(user.id, id);
  }
}
