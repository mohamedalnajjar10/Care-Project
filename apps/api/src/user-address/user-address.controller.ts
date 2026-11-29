import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import {
  type AuthenticatedRequest,
  extractUserId,
} from 'src/common/interfaces/authenticated-request.interface';
import { CreateAddressFromMapDto } from './dto/create-address-from-map.dto';
import { CreateUserAddressDto } from './dto/create-user-address.dto';
import { UpdateAddressDto } from './dto/update-user-address.dto';
import { UserAddressService } from './user-address.service';

@ApiTags('User Addresses')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('user/addresses')
export class UserAddressController {
  constructor(private readonly userAddressService: UserAddressService) {}

  @Post()
  @ApiOperation({ summary: 'Create a new address manually for current user' })
  async create(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateUserAddressDto,
  ) {
    return this.userAddressService.create(extractUserId(req), dto);
  }

  @Post('from-map')
  @ApiOperation({ summary: 'Create a new address from map coordinates' })
  async createFromMap(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateAddressFromMapDto,
  ) {
    return this.userAddressService.createFromMap(extractUserId(req), dto);
  }

  @Get()
  @ApiOperation({ summary: 'Get all addresses for current user' })
  async findAll(@Req() req: AuthenticatedRequest) {
    return this.userAddressService.findAllByUser(extractUserId(req));
  }

  @Get('default')
  @ApiOperation({ summary: 'Get default address for current user' })
  async findDefault(@Req() req: AuthenticatedRequest) {
    return this.userAddressService.findDefaultByUser(extractUserId(req));
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get address by id for current user' })
  @ApiParam({ name: 'id', type: String })
  async findOne(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.userAddressService.findOneById(extractUserId(req), id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update address for current user' })
  @ApiParam({ name: 'id', type: String })
  async update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAddressDto,
  ) {
    return this.userAddressService.update(extractUserId(req), id, dto);
  }

  @Patch(':id/default')
  @ApiOperation({ summary: 'Set address as default' })
  @ApiParam({ name: 'id', type: String })
  async setDefault(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.userAddressService.setDefault(extractUserId(req), id);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete address for current user' })
  @ApiParam({ name: 'id', type: String })
  async remove(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.userAddressService.remove(extractUserId(req), id);

    return {
      message: 'Address deleted successfully',
    };
  }
}
