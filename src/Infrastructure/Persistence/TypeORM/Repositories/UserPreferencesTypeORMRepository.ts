import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { UserPreferences } from "../../../../Domain/Entities/UserPreferences.js";
import type {
  IUserPreferencesRepository,
  PreferencesChanges,
} from "../../../../Domain/Repositories/IUserPreferencesRepository.js";
import { UserPreferencesEntity } from "../Entities/UserPreferencesEntity.js";
import * as UserPreferencesMapper from "../Mappers/UserPreferencesMapper.js";

@Injectable()
export class UserPreferencesTypeORMRepository
  implements IUserPreferencesRepository
{
  constructor(
    @InjectRepository(UserPreferencesEntity)
    private readonly repository: Repository<UserPreferencesEntity>,
  ) {}

  public async findByUserId(userId: string): Promise<UserPreferences | null> {
    const entity = await this.repository.findOne({ where: { userId } });
    if (!entity) {
      return null;
    }
    return UserPreferencesMapper.toDomain(entity);
  }

  public async findByUserIds(userIds: string[]): Promise<UserPreferences[]> {
    if (userIds.length === 0) {
      return [];
    }
    const entities = await this.repository.find({
      where: { userId: In(userIds) },
    });
    return entities.map((e) => UserPreferencesMapper.toDomain(e));
  }

  public async update(
    userId: string,
    changes: PreferencesChanges,
  ): Promise<UserPreferences> {
    // INSERT … ON CONFLICT (user_id) DO UPDATE of the fields given only: a
    // field left out takes its default on the first change, and keeps its
    // value afterwards
    const row = {
      userId,
      emailEnabled: changes.emailEnabled,
      inAppEnabled: changes.inAppEnabled,
      mutedEventTypes: changes.mutedEventTypes && [...changes.mutedEventTypes],
    };
    const { userId: _, ...fields } = row;
    if (Object.values(fields).every((value) => value === undefined)) {
      // Nothing to write: the saved preferences, or the defaults
      return (
        (await this.findByUserId(userId)) ?? UserPreferences.defaultsFor(userId)
      );
    }
    // TypeORM leaves the undefined fields out of the statement
    await this.repository.upsert(row, { conflictPaths: ["userId"] });
    const saved = await this.repository.findOneOrFail({ where: { userId } });
    return UserPreferencesMapper.toDomain(saved);
  }
}
