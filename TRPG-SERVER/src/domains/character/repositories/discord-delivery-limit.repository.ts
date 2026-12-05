import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import type { Model } from 'mongoose'
import { CHARACTER_MODEL, type CharacterDocument } from '../models/character.model'

interface LimitRecord { _id: string; bucket?: string; until?: Date; unknownUntil?: Date }

function bucketMapping(route: string, major: string, messageId?: string | null) {
  return messageId ? 'message:' + route + ':' + major + ':' + messageId : 'route:' + route
}

@Injectable()
export class DiscordDeliveryLimitRepository {
  constructor(@InjectModel(CHARACTER_MODEL) private readonly model: Model<CharacterDocument>) {}
  private get limits() { return this.model.db.collection<LimitRecord>('discord_bot_delivery_limits') }

  async waitUntil(route: string, major: string, messageId?: string | null): Promise<Date | null> {
    const routeKey = bucketMapping(route, major, messageId)
    const majorKey = 'major:' + major
    const keys = ['global', routeKey, majorKey, 'local:' + route + ':' + major]
    const records = await this.limits.find({ _id: { $in: keys } }).toArray()
    const bucket = records.find(r => r._id === routeKey)?.bucket
    if (bucket) {
      const shared = await this.limits.findOne({ _id: 'bucket:' + bucket + ':' + major })
      if (shared) records.push(shared)
    }
    // 同じチャンネルでは両方のbucketが判明した場合だけ、独立した制限と判断できる。
    const latest = Math.max(0, ...records.map(r => {
      const deadline = r._id === majorKey && bucket ? r.unknownUntil : r.until
      return deadline?.getTime() ?? 0
    }))
    return latest > Date.now() ? new Date(latest) : null
  }

  async observe(route: string, major: string, headers: Headers, retrySeconds?: number, global = false, messageId?: string | null) {
    const receivedAt = Date.now()
    const bucket = headers.get('x-ratelimit-bucket')
    const mapping = bucketMapping(route, major, messageId)
    if (bucket) await this.limits.updateOne({ _id: mapping }, { $set: { bucket } }, { upsert: true })
    const seconds = retrySeconds ?? (headers.get('x-ratelimit-remaining') === '0' ? Number(headers.get('x-ratelimit-reset-after')) : 0)
    if (!Number.isFinite(seconds) || seconds <= 0) return
    const until = new Date(receivedAt + Math.ceil(seconds * 1000))
    if (global || headers.get('x-ratelimit-global') === 'true' || headers.get('x-ratelimit-scope') === 'global') {
      await this.limits.updateOne({ _id: 'global' }, { $max: { until } }, { upsert: true })
      return
    }
    const knownBucket = bucket ?? (await this.limits.findOne({ _id: mapping }))?.bucket
    const key = knownBucket ? 'bucket:' + knownBucket + ':' + major : 'local:' + route + ':' + major
    await Promise.all([
      this.limits.updateOne({ _id: 'major:' + major }, { $max: knownBucket ? { until } : { until, unknownUntil: until } }, { upsert: true }),
      this.limits.updateOne({ _id: key }, { $max: { until } }, { upsert: true })
    ])
  }
}
