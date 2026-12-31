import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ArcadeService } from './arcade.service';
import { SubmitPatternMapDto } from './arcade.dto';
import { Permission } from '../../common/permissions';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';

@Permission('quiz.play')
@Controller('quiz/arcade')
export class ArcadeController {
  constructor(private readonly arcade: ArcadeService) {}

  @Post('pattern-map/scores')
  submit(@CurrentUser('id') userId: string, @Body() dto: SubmitPatternMapDto) {
    return this.arcade.submit(userId, dto);
  }

  @Get('pattern-map/leaderboard')
  leaderboard(@Query('period') period?: string) {
    return this.arcade.leaderboard(period === 'week' ? 'week' : 'all');
  }
}
