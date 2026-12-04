import { Test, TestingModule } from '@nestjs/testing';
import type { AuthenticatedRequest } from 'src/common/interfaces/authenticated-request.interface';
import { UserController } from './user.controller';
import { UsersService } from './user.service';
import { UserRole } from '@prisma/client';
import type { CreateUserDto } from './dto/create-user.dto';

const mockUsersService = {
  create: jest.fn(),
  findAll: jest.fn(),
  findByMobile: jest.fn(),
  findById: jest.fn(),
  update: jest.fn(),
  remove: jest.fn(),
};

describe('UserController', () => {
  let controller: UserController;

  const mockRequest = {
    user: { id: 'req-user-id', role: UserRole.PATIENT },
  } as AuthenticatedRequest;

  const mockUser = {
    id: 'user-123',
    fullName: 'Test User',
    mobile: '+201000000000',
    role: UserRole.PATIENT,
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UserController],
      providers: [{ provide: UsersService, useValue: mockUsersService }],
    }).compile();

    controller = module.get<UserController>(UserController);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('create', () => {
    it('should call service.create with correct DTO', async () => {
      const dto: CreateUserDto = { fullName: 'Test', mobile: '+201000000000' };
      mockUsersService.create.mockResolvedValue(mockUser);

      const result = await controller.create(dto);
      expect(result).toEqual(mockUser);
      expect(mockUsersService.create).toHaveBeenCalledWith(dto);
    });
  });

  describe('findAll', () => {
    it('should pass pagination to service.findAll', async () => {
      const paginatedResult = { data: [mockUser], total: 1 };
      mockUsersService.findAll.mockResolvedValue(paginatedResult);

      const result = await controller.findAll({ page: 2, limit: 20 });

      expect(result).toEqual(paginatedResult);
      expect(mockUsersService.findAll).toHaveBeenCalledWith(2, 20, {});
    });

    it('should use default pagination values if omitted', async () => {
      await controller.findAll({});
      expect(mockUsersService.findAll).toHaveBeenCalledWith(1, 10, {});
    });
  });

  describe('findByMobile', () => {
    it('should pass req user data to service', async () => {
      mockUsersService.findByMobile.mockResolvedValue(mockUser);

      const result = await controller.findByMobile('+201000', mockRequest);

      expect(result).toEqual(mockUser);
      expect(mockUsersService.findByMobile).toHaveBeenCalledWith(
        '+201000',
        'req-user-id',
        UserRole.PATIENT,
      );
    });
  });

  describe('findById', () => {
    it('should pass id and req user data to service', async () => {
      mockUsersService.findById.mockResolvedValue(mockUser);

      const result = await controller.findById('user-123', mockRequest);

      expect(result).toEqual(mockUser);
      expect(mockUsersService.findById).toHaveBeenCalledWith(
        'user-123',
        'req-user-id',
        UserRole.PATIENT,
      );
    });
  });

  describe('update', () => {
    it('should pass id, dto, and req user data to service', async () => {
      const dto = { fullName: 'Updated' };
      mockUsersService.update.mockResolvedValue({ ...mockUser, ...dto });

      const result = await controller.update('user-123', dto, mockRequest);

      expect(result.fullName).toEqual('Updated');
      expect(mockUsersService.update).toHaveBeenCalledWith(
        'user-123',
        dto,
        'req-user-id',
        UserRole.PATIENT,
      );
    });
  });

  describe('remove', () => {
    it('should pass id and req user data to service for deletion', async () => {
      const successMessage = { message: 'User deleted successfully' };
      mockUsersService.remove.mockResolvedValue(successMessage);

      const result = await controller.remove('user-123', mockRequest);

      expect(result).toEqual(successMessage);
      expect(mockUsersService.remove).toHaveBeenCalledWith(
        'user-123',
        'req-user-id',
        UserRole.PATIENT,
      );
    });
  });
});
