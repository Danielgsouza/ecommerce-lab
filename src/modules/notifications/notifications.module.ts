import { Module } from '@nestjs/common';
import { NotificationsConsumer } from './notifications.consumer';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

/**
 * Notificações não importa nenhum outro módulo: só reage a eventos.
 * É o desacoplamento que eventos trazem: Pedidos e Pagamentos nem sabem que ele existe.
 */
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationsConsumer],
})
export class NotificationsModule {}
