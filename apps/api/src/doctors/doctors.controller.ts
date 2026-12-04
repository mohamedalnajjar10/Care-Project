import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enums/role.enum';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import {
  type AuthenticatedRequest,
  extractUserId,
} from 'src/common/interfaces/authenticated-request.interface';
import { DoctorsService } from './doctors.service';
import {
  CreateDoctorProfileDto,
  OwnDoctorProfileDto,
  UpdateDoctorProfileDto,
} from './dto/create-doctor-profile.dto';
import { DoctorDetailDto } from './dto/doctor-detail.dto';
import { SearchDoctorsDto } from './dto/search-doctors.dto';

@ApiTags('Doctors & Favorites')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('doctors')
export class DoctorsController {
  constructor(private readonly doctorsService: DoctorsService) {}

  @Post('profile')
  @UseGuards(RolesGuard)
  @Roles(Role.DOCTOR)
  @ApiOperation({ summary: 'Create medical profile (doctors only)' })
  createMyProfile(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateDoctorProfileDto,
  ) {
    return this.doctorsService.createProfileForDoctor(extractUserId(req), dto);
  }

  @Get('me')
  @UseGuards(RolesGuard)
  @Roles(Role.DOCTOR)
  @ApiOperation({ summary: 'Read the current doctor’s professional profile' })
  @ApiOkResponse({ type: OwnDoctorProfileDto })
  @ApiNotFoundResponse({ description: 'The current doctor has no profile' })
  getMyProfile(@CurrentUser() user: { id: string }) {
    return this.doctorsService.getOwnProfile(user.id);
  }

  @Patch('profile')
  @UseGuards(RolesGuard)
  @Roles(Role.DOCTOR)
  @ApiOperation({ summary: 'Update the current doctor’s professional profile' })
  @ApiOkResponse({ type: OwnDoctorProfileDto })
  @ApiNotFoundResponse({ description: 'The current doctor has no profile' })
  updateMyProfile(
    @CurrentUser() user: { id: string },
    @Body() dto: UpdateDoctorProfileDto,
  ) {
    return this.doctorsService.updateOwnProfile(user.id, dto);
  }

  @Get('search')
  @ApiOperation({ summary: 'Search, filter, and sort doctors and specialties' })
  searchDoctors(
    @Req() req: AuthenticatedRequest,
    @Query() query: SearchDoctorsDto,
  ) {
    return this.doctorsService.searchDoctors(extractUserId(req), query);
  }

  @Get('favorites')
  @ApiOperation({ summary: 'List favorite doctors' })
  async getMyFavorites(@Req() req: AuthenticatedRequest) {
    return this.doctorsService.getFavorites(extractUserId(req));
  }

  @Post('favorite/:doctorProfileId/toggle')
  @UseGuards(RolesGuard)
  @Roles(Role.PATIENT)
  @ApiOperation({
    summary: 'Add or remove doctor from favorites (patients only)',
  })
  async toggleFavorite(
    @Req() req: AuthenticatedRequest,
    @Param('doctorProfileId', ParseUUIDPipe) doctorProfileId: string,
  ) {
    return this.doctorsService.toggleFavorite(
      extractUserId(req),
      doctorProfileId,
    );
  }

  @Put(':doctorProfileId/favorite')
  @UseGuards(RolesGuard)
  @Roles(Role.PATIENT)
  @ApiOperation({ summary: 'Save a doctor to the patient’s favorites' })
  saveFavorite(
    @CurrentUser() user: { id: string },
    @Param('doctorProfileId', ParseUUIDPipe) doctorProfileId: string,
  ) {
    return this.doctorsService.setFavorite(user.id, doctorProfileId, true);
  }

  @Delete(':doctorProfileId/favorite')
  @UseGuards(RolesGuard)
  @Roles(Role.PATIENT)
  @ApiOperation({ summary: 'Remove a doctor from the patient’s favorites' })
  removeFavorite(
    @CurrentUser() user: { id: string },
    @Param('doctorProfileId', ParseUUIDPipe) doctorProfileId: string,
  ) {
    return this.doctorsService.setFavorite(user.id, doctorProfileId, false);
  }

  @Post('sync')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Sync doctors and specialties to search index (admins only)',
  })
  async syncDoctors() {
    return this.doctorsService.syncAllDoctorsToSearch();
  }

  @Get(':doctorProfileId')
  @ApiOperation({ summary: 'Read a doctor profile for the directory' })
  @ApiOkResponse({ type: DoctorDetailDto })
  @ApiNotFoundResponse({ description: 'Doctor profile not found' })
  getDoctor(
    @CurrentUser() user: { id: string },
    @Param('doctorProfileId', ParseUUIDPipe) doctorProfileId: string,
  ) {
    return this.doctorsService.getDoctor(user.id, doctorProfileId);
  }
}
