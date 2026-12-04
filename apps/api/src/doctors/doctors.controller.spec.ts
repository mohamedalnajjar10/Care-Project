import { Test, TestingModule } from '@nestjs/testing';
import type { AuthenticatedRequest } from 'src/common/interfaces/authenticated-request.interface';
import { DoctorsController } from './doctors.controller';
import { DoctorsService } from './doctors.service';

describe('DoctorsController', () => {
  let controller: DoctorsController;

  const mockDoctorsService = {
    createProfileForDoctor: jest.fn(),
    searchDoctors: jest.fn(),
    getFavorites: jest.fn(),
    toggleFavorite: jest.fn(),
    syncAllDoctorsToSearch: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [DoctorsController],
      providers: [{ provide: DoctorsService, useValue: mockDoctorsService }],
    }).compile();

    controller = module.get<DoctorsController>(DoctorsController);
    jest.clearAllMocks();
  });

  describe('createMyProfile', () => {
    it('should call service with userId from request', async () => {
      const req = { user: { id: 'user-123' } } as AuthenticatedRequest;
      const dto = {
        specialtyId: 'spec-1',
        hospitalName: 'H',
        workingHours: '09:00–17:00',
      };

      await controller.createMyProfile(req, dto);

      expect(mockDoctorsService.createProfileForDoctor).toHaveBeenCalledWith(
        'user-123',
        dto,
      );
    });
  });

  describe('toggleFavorite', () => {
    it('should call service with correct params', async () => {
      const req = { user: { id: 'user-123' } } as AuthenticatedRequest;

      await controller.toggleFavorite(req, 'doctor-456');

      expect(mockDoctorsService.toggleFavorite).toHaveBeenCalledWith(
        'user-123',
        'doctor-456',
      );
    });
  });
});
