import mongoose from "mongoose";

const connectDB = async () => {
  try {
    const mongoURI = process.env.MONGO_URI || "mongodb://localhost/mock";
    mongoose.set("bufferCommands", false); // fail fast when MongoDB is offline
    const conn = await mongoose.connect(mongoURI);
    console.log(`MongoDB Connected: ${conn.connection.host}`);
  } catch (error) {
    console.warn("MongoDB not connected — some features may not work", error);
  }
};

export default connectDB;
