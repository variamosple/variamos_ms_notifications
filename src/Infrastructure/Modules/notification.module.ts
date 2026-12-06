import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { INotificationRepository } from "../../Domain/Repositories/INotificationRepository.js";
import { INotificationTemplateRepository } from "../../Domain/Repositories/INotificationTemplateRepository.js";
import { IUserPreferencesRepository } from "../../Domain/Repositories/IUserPreferencesRepository.js";
import { INotificationChannel } from "../../Domain/Services/INotificationChannel.js";
import { IUserService } from "../../Domain/Services/IUserService.js";
import { DeleteNotificationUseCase } from "../../UseCases/DeleteNotificationUseCase.js";
import { EmptyTrashUseCase } from "../../UseCases/EmptyTrashUseCase.js";
import { GetInboxUseCase } from "../../UseCases/GetInboxUseCase.js";
import { GetNotificationCountsUseCase } from "../../UseCases/GetNotificationCountsUseCase.js";
import { ManagePreferencesUseCase } from "../../UseCases/ManagePreferencesUseCase.js";
import { MarkAllAsReadUseCase } from "../../UseCases/MarkAllAsReadUseCase.js";
import { MarkAsReadUseCase } from "../../UseCases/MarkAsReadUseCase.js";
import { PurgeTrashUseCase } from "../../UseCases/PurgeTrashUseCase.js";
import { RestoreNotificationUseCase } from "../../UseCases/RestoreNotificationUseCase.js";
import {
  type SendNotificationStores,
  SendNotificationUseCase,
} from "../../UseCases/SendNotificationUseCase.js";
import { AccessTokenVerifier } from "../Auth/AccessTokenVerifier.js";
import {
  AddressThrottlerGuard,
  RATE_LIMITS,
  UserThrottlerGuard,
} from "../Auth/RateLimitGuards.js";
import { UserAccessGuard } from "../Auth/UserAccessGuard.js";
import { AutomaticWritesGate } from "../Config/AutomaticWritesGate.js";
import { NOTIFICATION_CONTROLLERS } from "../Controllers/notificationControllers.js";
import {
  TRASH_PURGE_SCHEDULE,
  TRASH_PURGE_SCHEDULE_TOKEN,
  TrashPurgeJob,
} from "../Jobs/TrashPurgeJob.js";
import { DatabaseModule } from "../Persistence/TypeORM/database.module.js";
import { UserServiceHttpClient } from "../Services/UserServiceHttpClient.js";
import {
  NotificationGateway,
  RootNotificationGateway,
} from "../WebSockets/NotificationGateway.js";
import { SocketQuota } from "../WebSockets/SocketQuota.js";
import {
  NOTIFICATION_CHANNEL,
  NOTIFICATION_REPOSITORY,
  NOTIFICATION_TEMPLATE_REPOSITORY,
  SEND_NOTIFICATION_STORES,
  USER_PREFERENCES_REPOSITORY,
  USER_SERVICE,
} from "./injectionTokens.js";

@Module({
  imports: [DatabaseModule, ThrottlerModule.forRoot(RATE_LIMITS)],
  controllers: NOTIFICATION_CONTROLLERS,
  providers: [
    AccessTokenVerifier,
    // In this order (NOT-11): the limit per address sees every request,
    // refused ones included; then every HTTP route checks the user access
    // token, unless it is marked with @SkipUserAccessCheck() (ADR-0001);
    // then the limit per user.
    { provide: APP_GUARD, useClass: AddressThrottlerGuard },
    { provide: APP_GUARD, useClass: UserAccessGuard },
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    // Shared by both gateways: a socket counts on either namespace
    SocketQuota,
    RootNotificationGateway,
    NotificationGateway,
    {
      provide: NOTIFICATION_CHANNEL,
      useExisting: NotificationGateway,
    },
    {
      provide: USER_SERVICE,
      useClass: UserServiceHttpClient,
    },
    // Factory Providers for Use Cases to decouple them from NestJS framework
    {
      provide: SEND_NOTIFICATION_STORES,
      useFactory: (
        notificationRepo: INotificationRepository,
        preferencesRepo: IUserPreferencesRepository,
        templateRepo: INotificationTemplateRepository,
      ): SendNotificationStores => ({
        notificationRepo,
        preferencesRepo,
        templateRepo,
      }),
      inject: [
        NOTIFICATION_REPOSITORY,
        USER_PREFERENCES_REPOSITORY,
        NOTIFICATION_TEMPLATE_REPOSITORY,
      ],
    },
    {
      provide: SendNotificationUseCase,
      useFactory: (
        stores: SendNotificationStores,
        userService: IUserService,
        notificationChannel: INotificationChannel,
      ) =>
        new SendNotificationUseCase({
          ...stores,
          userService,
          notificationChannel,
        }),
      inject: [SEND_NOTIFICATION_STORES, USER_SERVICE, NOTIFICATION_CHANNEL],
    },
    {
      provide: GetInboxUseCase,
      useFactory: (notificationRepo: INotificationRepository) =>
        new GetInboxUseCase(notificationRepo),
      inject: [NOTIFICATION_REPOSITORY],
    },
    {
      provide: GetNotificationCountsUseCase,
      useFactory: (notificationRepo: INotificationRepository) =>
        new GetNotificationCountsUseCase(notificationRepo),
      inject: [NOTIFICATION_REPOSITORY],
    },
    {
      provide: MarkAsReadUseCase,
      useFactory: (notificationRepo: INotificationRepository) =>
        new MarkAsReadUseCase(notificationRepo),
      inject: [NOTIFICATION_REPOSITORY],
    },
    {
      provide: MarkAllAsReadUseCase,
      useFactory: (notificationRepo: INotificationRepository) =>
        new MarkAllAsReadUseCase(notificationRepo),
      inject: [NOTIFICATION_REPOSITORY],
    },
    {
      provide: RestoreNotificationUseCase,
      useFactory: (notificationRepo: INotificationRepository) =>
        new RestoreNotificationUseCase(notificationRepo),
      inject: [NOTIFICATION_REPOSITORY],
    },
    {
      provide: PurgeTrashUseCase,
      useFactory: (notificationRepo: INotificationRepository) =>
        new PurgeTrashUseCase(notificationRepo),
      inject: [NOTIFICATION_REPOSITORY],
    },
    { provide: TRASH_PURGE_SCHEDULE_TOKEN, useValue: TRASH_PURGE_SCHEDULE },
    AutomaticWritesGate,
    TrashPurgeJob,
    {
      provide: EmptyTrashUseCase,
      useFactory: (notificationRepo: INotificationRepository) =>
        new EmptyTrashUseCase(notificationRepo),
      inject: [NOTIFICATION_REPOSITORY],
    },
    {
      provide: DeleteNotificationUseCase,
      useFactory: (notificationRepo: INotificationRepository) =>
        new DeleteNotificationUseCase(notificationRepo),
      inject: [NOTIFICATION_REPOSITORY],
    },
    {
      provide: ManagePreferencesUseCase,
      useFactory: (preferencesRepo: IUserPreferencesRepository) =>
        new ManagePreferencesUseCase(preferencesRepo),
      inject: [USER_PREFERENCES_REPOSITORY],
    },
  ],
})
export class NotificationModule {}
