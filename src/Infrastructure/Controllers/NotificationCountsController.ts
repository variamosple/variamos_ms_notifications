import { Controller, Get, UseFilters } from "@nestjs/common";
import type { Principal } from "../../Domain/Entities/Principal.js";
import { GetNotificationCountsUseCase } from "../../UseCases/GetNotificationCountsUseCase.js";
import { CurrentPrincipal } from "../Auth/CurrentPrincipal.js";
import { toCountsResponse } from "../DTOs/Responses.js";
import { DomainErrorFilter } from "../Filters/DomainErrorFilter.js";

/**
 * How many notifications the user of the token has. The drawer shows one
 * page at a time: the badge of the bell and the question before emptying
 * the trash read the whole folder here (EV-156, CMP-03).
 */
@Controller("notifications")
@UseFilters(DomainErrorFilter)
export class NotificationCountsController {
  constructor(
    private readonly getNotificationCountsUseCase: GetNotificationCountsUseCase,
  ) {}

  @Get("counts")
  public async getCounts(@CurrentPrincipal() principal: Principal) {
    return toCountsResponse(
      await this.getNotificationCountsUseCase.execute(principal.userId),
    );
  }
}
