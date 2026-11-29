import { Module } from '@nestjs/common';
import { MapsModule } from 'src/maps/maps.module';
import { UserAddressController } from './user-address.controller';
import { UserAddressService } from './user-address.service';

@Module({
  imports: [MapsModule],
  controllers: [UserAddressController],
  providers: [UserAddressService],
  exports: [UserAddressService],
})
export class AddressModule {}
