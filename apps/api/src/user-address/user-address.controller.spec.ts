import { Test, TestingModule } from '@nestjs/testing';
import type { AuthenticatedRequest } from 'src/common/interfaces/authenticated-request.interface';
import { UserAddressController } from './user-address.controller';
import { UserAddressService } from './user-address.service';
import { BadRequestException } from '@nestjs/common';
import type { CreateUserAddressDto } from './dto/create-user-address.dto';
import type { CreateAddressFromMapDto } from './dto/create-address-from-map.dto';

describe('UserAddressController', () => {
  let controller: UserAddressController;

  const mockUserId = 'user-123';
  const mockReq = {
    user: { sub: mockUserId, id: mockUserId },
  } as AuthenticatedRequest;

  const mockAddress = {
    id: 'address-123',
    userId: mockUserId,
    label: 'Home',
  };

  const mockUserAddressService = {
    create: jest.fn(),
    createFromMap: jest.fn(),
    findAllByUser: jest.fn(),
    findDefaultByUser: jest.fn(),
    findOneById: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    setDefault: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UserAddressController],
      providers: [
        { provide: UserAddressService, useValue: mockUserAddressService },
      ],
    }).compile();

    controller = module.get<UserAddressController>(UserAddressController);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('create', () => {
    it('should call service.create with correct data', async () => {
      const dto = {
        label: 'Work',
        latitude: 30,
        longitude: 30,
      } as CreateUserAddressDto;
      mockUserAddressService.create.mockResolvedValue(mockAddress);

      const result = await controller.create(mockReq, dto);
      expect(result).toEqual(mockAddress);
      expect(mockUserAddressService.create).toHaveBeenCalledWith(
        mockUserId,
        dto,
      );
    });
  });

  describe('createFromMap', () => {
    const dto = {
      latitude: 30,
      longitude: 30,
      label: 'Map',
    } as CreateAddressFromMapDto;

    it('should call service.createFromMap with correct data', async () => {
      mockUserAddressService.createFromMap.mockResolvedValue(mockAddress);

      const result = await controller.createFromMap(mockReq, dto);
      expect(result).toEqual(mockAddress);
      expect(mockUserAddressService.createFromMap).toHaveBeenCalledWith(
        mockUserId,
        dto,
      );
    });

    it('should throw BadRequestException if user id is missing from token', async () => {
      const badReq = { user: {} } as AuthenticatedRequest;
      await expect(controller.createFromMap(badReq, dto)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('findAll', () => {
    it('should return all addresses for current user', async () => {
      mockUserAddressService.findAllByUser.mockResolvedValue([mockAddress]);
      const result = await controller.findAll(mockReq);
      expect(result).toEqual([mockAddress]);
      expect(mockUserAddressService.findAllByUser).toHaveBeenCalledWith(
        mockUserId,
      );
    });
  });

  describe('findDefault', () => {
    it('should return default address', async () => {
      mockUserAddressService.findDefaultByUser.mockResolvedValue(mockAddress);
      const result = await controller.findDefault(mockReq);
      expect(result).toEqual(mockAddress);
      expect(mockUserAddressService.findDefaultByUser).toHaveBeenCalledWith(
        mockUserId,
      );
    });
  });

  describe('findOne', () => {
    it('should return specific address', async () => {
      mockUserAddressService.findOneById.mockResolvedValue(mockAddress);
      const result = await controller.findOne(mockReq, 'address-123');
      expect(result).toEqual(mockAddress);
      expect(mockUserAddressService.findOneById).toHaveBeenCalledWith(
        mockUserId,
        'address-123',
      );
    });
  });

  describe('update', () => {
    it('should update specific address', async () => {
      const dto = { label: 'Updated' } as Partial<CreateUserAddressDto>;
      mockUserAddressService.update.mockResolvedValue({
        ...mockAddress,
        ...dto,
      });

      const result = await controller.update(mockReq, 'address-123', dto);
      expect(result.label).toEqual('Updated');
      expect(mockUserAddressService.update).toHaveBeenCalledWith(
        mockUserId,
        'address-123',
        dto,
      );
    });
  });

  describe('setDefault', () => {
    it('should set specific address as default', async () => {
      mockUserAddressService.setDefault.mockResolvedValue({
        ...mockAddress,
        isDefault: true,
      });
      const result = await controller.setDefault(mockReq, 'address-123');
      expect(result.isDefault).toBe(true);
      expect(mockUserAddressService.setDefault).toHaveBeenCalledWith(
        mockUserId,
        'address-123',
      );
    });
  });

  describe('remove', () => {
    it('should delete address and return success message', async () => {
      mockUserAddressService.remove.mockResolvedValue(undefined);
      const result = await controller.remove(mockReq, 'address-123');
      expect(result).toEqual({ message: 'Address deleted successfully' });
      expect(mockUserAddressService.remove).toHaveBeenCalledWith(
        mockUserId,
        'address-123',
      );
    });
  });
});
