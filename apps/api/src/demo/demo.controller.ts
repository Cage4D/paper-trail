import { Body, Controller, Get, HttpCode, Inject, Ip, Param, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ReleaseBody, qorAddress } from '@paper-trail/shared';
import { ZodPipe } from '../common/zod.pipe.js';
import { CurrentSession, SessionGuard, type Session } from '../auth/session.js';
import { DemoService } from './demo.service.js';
import { JurorService } from './juror.service.js';

const ActBody = z.object({ as: z.string().min(1).max(32), action: z.enum(['release', 'open', 'remove-invigilator', 'submit-scripts']), params: z.record(z.string(), z.string()).optional() });
const LeakBody = z.object({ centre: z.enum(['A', 'B']).default('B') });
/** Optional body of /demo/start: juror key mode's Examiner 2 (the card is checked against the chain). */
export const StartBody = z
  .object({ examiner2: z.object({ address: qorAddress, recipientCard: z.record(z.string(), z.unknown()) }).optional() })
  .optional()
  .transform((b) => b ?? {});
export const FundBody = z.object({ address: qorAddress });
export const JurorReleaseBody = ReleaseBody.extend({ centre: z.enum(['A', 'B']).default('A') });
/** A leaked excerpt as edited by the juror: non-blank, at most 20 kB of UTF-8. */
export const TRACE_MAX_BYTES = 20 * 1024;
export const TraceBody = z.object({
  text: z
    .string()
    .refine((t) => t.trim().length > 0, 'empty')
    .refine((t) => Buffer.byteLength(t, 'utf8') <= TRACE_MAX_BYTES, 'over 20 kB'),
});

/** Judge mode (spec §8). DEMO keys, testnet only. /demo/start is rate-limited to 5 per hour per IP, /trace to 60 per 10 min. */
@Controller('demo')
export class DemoController {
  constructor(
    @Inject(DemoService) private readonly demo: DemoService,
    @Inject(JurorService) private readonly juror: JurorService,
  ) {}

  @Post('start')
  start(@Ip() ip: string, @Body(new ZodPipe(StartBody)) b: z.infer<typeof StartBody>) {
    return this.demo.start(ip ?? 'unknown', b.examiner2);
  }

  /** Juror key mode on this server? (the web app shows "Play Examiner 2 with your own key" only then) */
  @Get('juror/mode')
  jurorMode() {
    return { enabled: this.juror.enabled() };
  }

  /** Juror key mode: a capped drip of testnet QOR to a brand-new browser key, for registering it. */
  @Post('juror/fund')
  @HttpCode(200)
  fund(@Ip() ip: string, @Body(new ZodPipe(FundBody)) b: z.infer<typeof FundBody>) {
    return this.juror.fund(b.address, ip ?? 'unknown');
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.demo.get(id);
  }

  @Post(':id/act')
  @HttpCode(200)
  act(@Param('id') id: string, @Body(new ZodPipe(ActBody)) b: z.infer<typeof ActBody>) {
    return this.demo.act(id, b.as, b.action, b.params ?? {});
  }

  @Post(':id/leak')
  @HttpCode(200)
  leak(@Param('id') id: string, @Body(new ZodPipe(LeakBody)) b: z.infer<typeof LeakBody>) {
    return this.demo.leak(id, b.centre);
  }

  @Post(':id/trace')
  @HttpCode(200)
  trace(@Param('id') id: string, @Ip() ip: string, @Body(new ZodPipe(TraceBody)) b: z.infer<typeof TraceBody>) {
    return this.demo.trace(id, b.text, ip ?? 'unknown');
  }

  /** Juror key mode: relay the juror's browser-signed release unchanged (the session is the juror's SIWQ sign-in). */
  @Post(':id/juror/release')
  @UseGuards(SessionGuard)
  @HttpCode(200)
  jurorRelease(@Param('id') id: string, @CurrentSession() s: Session, @Body(new ZodPipe(JurorReleaseBody)) b: z.infer<typeof JurorReleaseBody>) {
    const { centre, ...body } = b;
    return this.demo.jurorRelease(id, s, centre, body);
  }
}
