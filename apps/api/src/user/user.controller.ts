import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enums/role.enum';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import {
  type AuthenticatedRequest,
  extractUserId,
} from 'src/common/interfaces/authenticated-request.interface';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserListQueryDto } from './dto/user-list-query.dto';
import { UsersService } from './user.service';

@ApiTags('Users (Doctors & Patients)')
@ApiBearerAuth()
@Controller('user')
@UseGuards(JwtAuthGuard, RolesGuard)
export class UserController {
  constructor(private readonly userService: UsersService) {}

  @Post('create')
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Create a new user (Admin only)' })
  async create(@Body() createUserDto: CreateUserDto) {
    return this.userService.create(createUserDto);
  }

  @Get()
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Get all users with pagination (Admin only)' })
  async findAll(@Query() query: UserListQueryDto) {
    const pageNumber = query.page ?? 1;
    const limitNumber = query.limit ?? 10;
    const { role, activity, search } = query;
    return this.userService.findAll(pageNumber, limitNumber, {
      role,
      activity,
      search,
    });
  }

  @Get('mobile/:mobile')
  @ApiOperation({ summary: 'Get user by mobile number (Owner or Admin)' })
  async findByMobile(
    @Param('mobile') mobile: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const currentUserId = extractUserId(req);
    const currentUserRole = req.user.role;
    return this.userService.findByMobile(
      mobile,
      currentUserId,
      currentUserRole,
    );
  }

  @Get(':id')
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Get user by ID (Admin only)' })
  @ApiParam({ name: 'id', description: 'User ID' })
  async findById(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const currentUserId = extractUserId(req);
    const currentUserRole = req.user.role;
    return this.userService.findById(id, currentUserId, currentUserRole);
  }

  @Patch('/update/:id')
  @ApiOperation({ summary: 'Update user details (Owner or Admin)' })
  @ApiParam({ name: 'id', description: 'User ID' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateUserDto: UpdateUserDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const currentUserId = extractUserId(req);
    const currentUserRole = req.user.role;
    return this.userService.update(
      id,
      updateUserDto,
      currentUserId,
      currentUserRole,
    );
  }

  @Delete('/delete/:id')
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Delete a user (Admin only)' })
  @ApiParam({ name: 'id', description: 'User ID' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const currentUserId = extractUserId(req);
    const currentUserRole = req.user.role;
    return this.userService.remove(id, currentUserId, currentUserRole);
  }
}
