import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { Notification, NotificationsService } from './notifications.service';

@Controller()
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('orders/:orderId/notifications')
  forOrder(@Param('orderId', ParseUUIDPipe) orderId: string): Promise<Notification[]> {
    return this.notifications.forOrder(orderId);
  }
}
