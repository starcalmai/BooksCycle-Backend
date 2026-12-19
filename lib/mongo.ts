import { GridFSBucket, MongoClient } from "mongodb";

const uri = process.env.MONGODB_URI;
const databaseName = process.env.MONGODB_DB || "bookcycle";
let clientPromise: Promise<MongoClient> | undefined;

export const useMongo = !!uri && !process.env.BOOKCYCLE_DATA_FILE;

export async function mongoDatabase() {
  if (!uri) throw new Error("MONGODB_URI is not configured.");
  clientPromise ??= new MongoClient(uri, { serverSelectionTimeoutMS: 10000 }).connect().catch((error) => {
    clientPromise = undefined;
    throw error;
  });
  return (await clientPromise).db(databaseName);
}

export async function imageBucket() {
  return new GridFSBucket(await mongoDatabase(), { bucketName: "images" });
}
