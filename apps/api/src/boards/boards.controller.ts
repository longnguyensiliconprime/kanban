import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Ctx, ReqCtx } from '../common/request-context';
import { BoardsService } from './boards.service';
import { CardsService } from './cards.service';
import {
  ColumnDto, CommentDto, CreateBoardDto, CreateCardDto, ListBoardsQuery, MoveCardDto, ReorderColumnsDto,
  UpdateBoardDto, UpdateCardDto,
} from './dto/board.dto';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

@ApiTags('boards')
@ApiBearerAuth()
@Controller()
export class BoardsController {
  constructor(private readonly boards: BoardsService) {}

  @Get('workspaces/:id/boards')
  list(@ReqCtx() ctx: Ctx, @Id() id: string, @Query() q: ListBoardsQuery) {
    return this.boards.list(ctx.user.id, id, q.archived);
  }

  @Post('workspaces/:id/boards')
  create(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: CreateBoardDto) {
    return this.boards.create(ctx, id, dto);
  }

  @Get('boards/:id')
  get(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.boards.get(ctx.user.id, id);
  }

  @Patch('boards/:id')
  update(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: UpdateBoardDto) {
    return this.boards.update(ctx, id, dto);
  }

  @Post('boards/:id/archive')
  archive(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.boards.setArchived(ctx, id, true);
  }

  @Post('boards/:id/restore')
  restore(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.boards.setArchived(ctx, id, false);
  }

  @HttpCode(204)
  @Delete('boards/:id')
  remove(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.boards.remove(ctx, id);
  }

  @Get('boards/:id/archived-cards')
  archivedCards(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.boards.archivedCards(ctx.user.id, id);
  }

  @Post('boards/:id/columns')
  createColumn(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: ColumnDto) {
    return this.boards.createColumn(ctx, id, dto);
  }

  @HttpCode(204)
  @Post('boards/:id/columns/reorder')
  reorder(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: ReorderColumnsDto) {
    return this.boards.reorderColumns(ctx, id, dto);
  }

  @Patch('columns/:id')
  renameColumn(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: ColumnDto) {
    return this.boards.renameColumn(ctx, id, dto);
  }

  @HttpCode(204)
  @Delete('columns/:id')
  removeColumn(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.boards.removeColumn(ctx, id);
  }
}

@ApiTags('cards')
@ApiBearerAuth()
@Controller()
export class CardsController {
  constructor(private readonly cards: CardsService) {}

  @Post('columns/:id/cards')
  create(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: CreateCardDto) {
    return this.cards.create(ctx, id, dto);
  }

  @Get('cards/:id')
  get(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.cards.get(ctx.user.id, id);
  }

  @Patch('cards/:id')
  update(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: UpdateCardDto) {
    return this.cards.update(ctx, id, dto);
  }

  @HttpCode(200)
  @Post('cards/:id/move')
  move(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: MoveCardDto) {
    return this.cards.move(ctx, id, dto);
  }

  @HttpCode(200)
  @Post('cards/:id/archive')
  archive(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.cards.setArchived(ctx, id, true);
  }

  @HttpCode(200)
  @Post('cards/:id/restore')
  restore(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.cards.setArchived(ctx, id, false);
  }

  @HttpCode(204)
  @Delete('cards/:id')
  remove(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.cards.remove(ctx, id);
  }

  @Post('cards/:id/comments')
  addComment(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: CommentDto) {
    return this.cards.addComment(ctx, id, dto);
  }

  @Patch('comments/:id')
  editComment(@ReqCtx() ctx: Ctx, @Id() id: string, @Body() dto: CommentDto) {
    return this.cards.editComment(ctx, id, dto);
  }

  @HttpCode(204)
  @Delete('comments/:id')
  deleteComment(@ReqCtx() ctx: Ctx, @Id() id: string) {
    return this.cards.deleteComment(ctx, id);
  }
}
