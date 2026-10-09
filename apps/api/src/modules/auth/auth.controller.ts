import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req } from "@nestjs/common";
import { z } from "zod";
import { AnyUser, AuthUser, CurrentUser, Public, RateLimited } from "../../common/auth";
import { parse } from "../../common/errors";
import { AuthService } from "./auth.service";

const phone = z.string().trim().min(8).max(20);
const dob = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");
const nickname = z.string().trim().min(3).max(20);
const device = z.string().max(100).optional();

const credentials = {
  phone: phone.optional(),
  otp: z.string().trim().length(6).regex(/^\d+$/).optional(),
  email: z.string().trim().toLowerCase().email().max(200).optional(),
  password: z.string().min(1).max(128).optional(),
};

const studentSchema = z.object({
  ...credentials,
  nickname,
  dateOfBirth: dob,
  realName: z.string().trim().max(80).optional(),
  referralCode: z.string().trim().max(12).optional(),
  acceptTerms: z.literal(true, { message: "Please accept the Terms and Privacy Policy." }),
  device,
});

const adultSchema = z.object({
  ...credentials,
  nickname: nickname.optional(),
  realName: z.string().trim().max(80).optional(),
  acceptTerms: z.literal(true, { message: "Please accept the Terms and Privacy Policy." }),
  device,
});

@Controller()
export class AuthController {
  constructor(@Inject(AuthService) private auth: AuthService) {}

  @Public()
  @RateLimited("otp_request")
  @Post("auth/otp/request")
  @HttpCode(200)
  requestOtp(@Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ phone, purpose: z.enum(["signup", "login", "password_reset"]) }), body);
    return this.auth.requestOtp(b.phone, b.purpose, req.ip);
  }

  @Public()
  @Get("auth/nickname")
  nickname(@Query("nickname") nick: string) {
    return this.auth.checkNickname(parse(nickname, nick));
  }

  @Public()
  @RateLimited("register")
  @Post("auth/register/student")
  registerStudent(@Body() body: unknown, @Req() req: { ip?: string }) {
    const { acceptTerms: _a, ...b } = parse(studentSchema, body);
    return this.auth.registerStudent({ ...b, ip: req.ip });
  }

  @Public()
  @RateLimited("register")
  @Post("auth/register/parent")
  async registerParent(@Body() body: unknown, @Req() req: { ip?: string }) {
    const { acceptTerms: _a, ...b } = parse(adultSchema, body);
    const r = await this.auth.registerAdult({ ...b, nickname: b.nickname ?? "", ip: req.ip }, "parent");
    return { session: r.session, userId: r.userId };
  }

  @Public()
  @RateLimited("register")
  @Post("auth/register/teacher")
  async registerTeacher(@Body() body: unknown, @Req() req: { ip?: string }) {
    const { acceptTerms: _a, schoolId, ...b } = parse(adultSchema.extend({ schoolId: z.string().uuid() }), body);
    const r = await this.auth.registerAdult({ ...b, nickname: b.nickname ?? "", ip: req.ip }, "teacher", schoolId);
    return { session: r.session, userId: r.userId, verification: "pending" as const };
  }

  @Public()
  @RateLimited("login")
  @Post("auth/login")
  @HttpCode(200)
  async login(@Body() body: unknown) {
    const b = parse(z.object({ identifier: z.string().trim().min(3).max(200), password: z.string().min(1).max(128), device }), body);
    return { session: await this.auth.loginPassword(b.identifier, b.password, b.device) };
  }

  @Public()
  @RateLimited("otp_verify")
  @Post("auth/login/otp")
  @HttpCode(200)
  async loginOtp(@Body() body: unknown) {
    const b = parse(z.object({ phone, otp: z.string().trim().length(6), device }), body);
    return { session: await this.auth.loginOtp(b.phone, b.otp, b.device) };
  }

  @Public()
  @Post("auth/refresh")
  @HttpCode(200)
  async refresh(@Body() body: unknown) {
    return { session: await this.auth.refresh(parse(z.object({ refreshToken: z.string().min(10).max(200) }), body).refreshToken) };
  }

  @Public()
  @Post("auth/logout")
  @HttpCode(200)
  async logout(@Body() body: unknown) {
    await this.auth.logout(parse(z.object({ refreshToken: z.string().min(10).max(200) }), body).refreshToken);
    return { ok: true };
  }

  @Public()
  @RateLimited("password_reset")
  @Post("auth/password/forgot")
  @HttpCode(200)
  forgot(@Body() body: unknown, @Req() req: { ip?: string }) {
    return this.auth.requestPasswordReset(parse(z.object({ identifier: z.string().trim().min(3).max(200) }), body).identifier, req.ip);
  }

  @Public()
  @RateLimited("otp_verify")
  @Post("auth/password/reset")
  @HttpCode(200)
  async reset(@Body() body: unknown) {
    const b = parse(z.object({ identifier: z.string().trim().min(3).max(200), otp: z.string().trim().length(6), newPassword: z.string().min(1).max(128) }), body);
    await this.auth.resetPassword(b.identifier, b.otp, b.newPassword);
    return { ok: true };
  }

  @AnyUser()
  @Get("me")
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user);
  }
}
