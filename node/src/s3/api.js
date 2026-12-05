const {
    S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, paginateListObjectsV2,
} = require('@aws-sdk/client-s3');
const { HttpError } = require('../common/http');
const { exportKeyPattern } = require('../common/telegram');

const bucket = process.env.RUSTFS_BUCKET || 'telegram';
let client;

function connect() {
    if (!client) {
        const { RUSTFS_ACCESS_KEY: accessKeyId, RUSTFS_SECRET_KEY: secretAccessKey } = process.env;
        if (!accessKeyId || !secretAccessKey) throw new HttpError(503, 'Хранилище выгрузок не настроено');
        client = new S3Client({
            endpoint: process.env.RUSTFS_ENDPOINT || 'http://127.0.0.1:9000',
            region: 'us-east-1',
            forcePathStyle: true,
            credentials: { accessKeyId, secretAccessKey },
            requestChecksumCalculation: 'WHEN_REQUIRED',
        });
    }
    return client;
}

function object(key) {
    if (!exportKeyPattern.test(key)) throw new HttpError(400, 'Укажите ключ выгрузки в параметре key');
    return { Bucket: bucket, Key: key };
}

function status(error) {
    return error.$metadata?.httpStatusCode;
}

async function create(key, body, uploadedBy) {
    const params = object(key);
    try {
        await connect().send(new PutObjectCommand({
            ...params,
            Body: body,
            ContentType: 'application/json',
            Metadata: { uploader: Buffer.from(uploadedBy).toString('base64') },
            IfNoneMatch: '*',
        }));
    } catch (error) {
        if (status(error) !== 412) throw error;
    }
}

async function read(key, signal) {
    const params = object(key);
    try {
        const { Body, ContentLength } = await connect().send(new GetObjectCommand(params), { abortSignal: signal });
        return { body: Body, size: ContentLength };
    } catch (error) {
        if (status(error) === 404) throw new HttpError(404, 'Выгрузка не найдена');
        throw error;
    }
}

async function update(key, body) {
    const params = object(key);
    try {
        const { ETag, Metadata } = await connect().send(new HeadObjectCommand(params));
        await connect().send(new PutObjectCommand({
            ...params, Body: body, ContentType: 'application/json', Metadata, IfMatch: ETag,
        }));
    } catch (error) {
        if (status(error) === 404) throw new HttpError(404, 'Выгрузка не найдена');
        if (status(error) === 412) throw new HttpError(409, 'Выгрузка уже изменилась');
        throw error;
    }
}

async function deleteFile(key) {
    await connect().send(new DeleteObjectCommand(object(key)));
}

async function* list() {
    const storage = connect();
    for await (const page of paginateListObjectsV2({ client: storage, pageSize: 20 }, { Bucket: bucket })) {
        const keys = (page.Contents ?? []).map(item => item.Key).filter(key => exportKeyPattern.test(key));
        const rows = await Promise.all(keys.map(async key => {
            try {
                const { LastModified, Metadata } = await storage.send(new HeadObjectCommand(object(key)));
                const uploader = Metadata?.uploader;
                return {
                    key, uploadedAt: LastModified.toISOString(),
                    uploadedBy: uploader ? Buffer.from(uploader, 'base64').toString('utf8') : null,
                };
            } catch (error) {
                if (status(error) === 404) return null;
                throw error;
            }
        }));
        yield rows.filter(Boolean);
    }
}

module.exports = { bucket, create, read, update, delete: deleteFile, list, exportKeyPattern };
