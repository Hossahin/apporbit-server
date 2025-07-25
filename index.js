require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
var app = express();
const port = process.env.PORT || 3000;
const stripe = require("stripe")(process.env.PAYMENT_GETEWAY_KEY);
const admin = require("firebase-admin");

const decoded = Buffer.from(
  process.env.FIREBASE_SERVICE_KEY,
  "base64"
).toString("utf-8");
var serviceAccount = JSON.parse(decoded);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

app.use(
  cors({
    origin: ["http://localhost:5173", "https://assignment-12-apporbit.web.app"],
    credentials: true,
  })
);
app.use(express.json());

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.zwhgf1c.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    const AppOrbit = client.db("AppOrbit");
    const usersCollection = AppOrbit.collection("userData");
    const productCollection = AppOrbit.collection("productsData");
    const reviewCollection = AppOrbit.collection("reviewData");
    const couponCollection = AppOrbit.collection("couponData");
    const paymentCollection = AppOrbit.collection("paymentData");
    const newsletterCollection = AppOrbit.collection("newsletterData");

    const verifyJWT = async (req, res, next) => {
      const token = req?.headers?.authorization?.split(" ")[1];

      if (!token)
        return res.status(401).send({ message: "Unauthorized Access!" });
      try {
        const decoded = await admin.auth().verifyIdToken(token);
        req.tokenEmail = decoded.email;
        next();
      } catch (err) {
        return res.status(401).send({ message: "Unauthorized Access!" });
      }
    };

    const verifyAdmin = async (req, res, next) => {
      try {
        const email = req.tokenEmail;

        if (!email) {
          return res.status(401).send({ message: "Unauthorized access" });
        }

        const user = await usersCollection.findOne({ email });

        if (!user || user.role !== "Admin") {
          return res.status(403).send({ message: "Forbidden access" });
        }

        next();
      } catch (error) {
        res.status(500).send({ message: "Internal server error" });
      }
    };

    const verifyModerator = async (req, res, next) => {
      try {
        const email = req.tokenEmail;

        if (!email) {
          return res.status(401).send({ message: "Unauthorized access" });
        }

        const user = await usersCollection.findOne({ email });

        if (!user || user.role !== "Moderator") {
          return res.status(403).send({ message: "Forbidden access" });
        }

        next();
      } catch (error) {
        res.status(500).send({ message: "Internal server error" });
      }
    };

    app.post("/userInfo", async (req, res) => {
      try {
        const { name, email, photo } = req.body;

        const existingUser = await usersCollection.findOne({ email });

        if (existingUser) {
          return res
            .status(200)
            .send({ success: false, message: "User already exists." });
        }

        const userData = {
          name,
          email,
          photo,
          role: "users",
          subscription: false,
          postLimit: 1,
          createdAt: new Date(),
        };

        const result = await usersCollection.insertOne(userData);

        res.status(201).send({
          success: true,
          message: "User inserted successfully.",
          data: result,
        });
      } catch (error) {
        res.status(500).send({ success: false, message: "Server error." });
      }
    });

    app.get("/users/role/:email", verifyJWT, async (req, res) => {
      const email = req.params.email;

      try {
        const user = await usersCollection.findOne({ email: email });

        if (!user) {
          return res.status(404).send({ message: "User not found" });
        }
        res.send({ role: user.role || "users" });
      } catch (error) {
        res.status(500).send({ message: "Internal server error" });
      }
    });

    app.get(
      "/pending-products",
      verifyJWT,
      verifyModerator,
      async (req, res) => {
        try {
          const result = await productCollection
            .aggregate([
              {
                $match: {
                  status: { $in: ["pending", "Accepted", "Rejected"] },
                },
              },
              {
                $addFields: {
                  statusRank: {
                    $switch: {
                      branches: [
                        { case: { $eq: ["$status", "pending"] }, then: 1 },
                        { case: { $eq: ["$status", "Accepted"] }, then: 2 },
                        { case: { $eq: ["$status", "Rejected"] }, then: 3 },
                      ],
                      default: 4,
                    },
                  },
                },
              },
              {
                $sort: { statusRank: 1, timestamp: -1 },
              },
            ])
            .toArray();

          res.send(result);
        } catch (error) {
          console.error("Failed to fetch sorted products:", error);
          res.status(500).send({ error: "Failed to fetch products" });
        }
      }
    );

    app.post("/productInfo", verifyJWT, async (req, res) => {
      const {
        productName,
        photo,
        description,
        ownerName,
        ownerEmail,
        ownerImage,
        externalLink,
        tags,
      } = req.body;

      const productData = {
        productName,
        productImage: photo,
        description,
        ownerName,
        ownerEmail,
        ownerImage,
        externalLink,
        status: "pending",
        timestamp: new Date(),
        votes: 0,
        voteDetails: [],
        reportDetails: [],
        isFeatured: false,
        report: false,
        tags,
      };
      const result = await productCollection.insertOne(productData);
      res.send(result);
    });

    app.post("/subscribenewsletter", async (req, res) => {
      try {
        const data = req.body;
        const updateDoc = { ...data, subscribedAt: new Date() };
        const result = await newsletterCollection.insertOne(updateDoc);
        res.send(result);
      } catch (error) {
        res.send({ message: "Internal server error." });
      }
    });

    app.get("/products/search", async (req, res) => {
      try {
        const searchParams = req.query.searchParams;
        const page = parseInt(req.query.page) || 1;
        const limit = 3;
        const skip = (page - 1) * limit;

        let query = { status: "Accepted" };

        if (searchParams) {
          query.tags = { $in: [new RegExp(searchParams, "i")] };
        }

        const totalCount = await productCollection.countDocuments(query);
        const totalPages = Math.ceil(totalCount / limit);

        const products = await productCollection
          .find(query)
          .sort({ timestamp: -1 })
          .skip(skip)
          .limit(limit)
          .toArray();

        res.status(200).send({
          products,
          totalPages,
        });
      } catch (error) {
        res.status(500).send({ error: "Server error while searching." });
      }
    });

    app.get("/userInfo/:email", verifyJWT, async (req, res) => {
      try {
        const email = req.params.email;
        const query = { email };
        const result = await usersCollection.findOne(query);

        if (!result) {
          return res.status(404).json({ message: "User not found" });
        }

        res.send(result);
      } catch (error) {
        res.status(500).send({ message: "Internal Server Error" });
      }
    });

    app.patch("/postLimit/:email", verifyJWT, async (req, res) => {
      const email = req.params.email;
      try {
        const result = await usersCollection.updateOne(
          { email, postLimit: { $gte: 1 } },
          { $inc: { postLimit: -1 } }
        );
        if (result.modifiedCount > 0) {
          res.send({ success: true, message: "Post limit decremented." });
        } else {
          res.send({ success: false, message: "User not found or no change." });
        }
      } catch (error) {
        res
          .status(500)
          .send({ success: false, message: "Error updating postLimit." });
      }
    });

    app.get("/coupon", async (req, res) => {
      try {
        const result = await couponCollection
          .find()
          .sort({ expiryDate: 1 })
          .toArray();

        res.send(result);
      } catch (err) {
        res.status(500).send({ error: "Server error retrieving coupons." });
      }
    });
    app.get("/admin-page-coupon", verifyJWT, verifyAdmin, async (req, res) => {
      try {
        const result = await couponCollection
          .find()
          .sort({ expiryDate: 1 })
          .toArray();

        res.send(result);
      } catch (err) {
        res.status(500).send({ error: "Server error retrieving coupons." });
      }
    });

    app.put("/coupon/:id", verifyJWT, verifyAdmin, async (req, res) => {
      const id = req.params.id;
      const data = req.body;
      const query = { _id: new ObjectId(id) };
      const updateDoc = {
        $set: data,
      };

      const result = await couponCollection.updateOne(query, updateDoc);
      res.send(result);
    });

    app.get("/coupon/:id", verifyJWT, verifyAdmin, async (req, res) => {
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };
      const result = await couponCollection.findOne(query);
      res.send(result);
    });

    app.post("/coupon", verifyJWT, verifyAdmin, async (req, res) => {
      const coupon = req.body;
      const result = await couponCollection.insertOne(coupon);
      res.send(result);
    });

    app.delete("/coupon/:id", verifyJWT, verifyAdmin, async (req, res) => {
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };
      try {
        const result = await couponCollection.deleteOne(query);
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: "Failed to delete the coupon." });
      }
    });

    app.get("/manage-users", verifyJWT, verifyAdmin, async (req, res) => {
      const result = await usersCollection
        .find()
        .sort({ createdAt: -1 })
        .toArray();
      res.send(result);
    });

    app.get(
      "/reported-contents",
      verifyJWT,
      verifyModerator,
      async (req, res) => {
        const query = { report: true };
        const result = await productCollection
          .find(query)
          .sort({ timestamp: -1 })
          .toArray();
        res.send(result);
      }
    );

    app.put("/reported-contents/:id", verifyJWT, async (req, res) => {
      try {
        const id = req.params.id;
        const { userEmail } = req.body;

        const filter = { _id: new ObjectId(id) };
        const product = await productCollection.findOne(filter);

        if (product?.reportDetails?.includes(userEmail)) {
          return res.send({ alreadyReported: true });
        }

        const updateDoc = {
          $set: { report: true },
          $addToSet: { reportDetails: userEmail },
        };

        const result = await productCollection.updateOne(filter, updateDoc);
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: "Internal Server Error" });
      }
    });

    app.delete("/product-delete/:id", verifyJWT, async (req, res) => {
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };
      const result = await productCollection.deleteOne(query);
      res.send(result);
    });

    app.get("/my-products", verifyJWT, async (req, res) => {
      const email = req.query.email;
      const query = { ownerEmail: email };
      const result = await productCollection.find(query).toArray();
      res.send(result);
    });

    app.get("/dashboard/summary", verifyJWT, verifyAdmin, async (req, res) => {
      try {
        const totalUsers = await usersCollection.estimatedDocumentCount();
        const adminCount = await usersCollection.countDocuments({
          role: "Admin",
        });
        const moderatorCount = await usersCollection.countDocuments({
          role: "Moderator",
        });
        const userCount = await usersCollection.countDocuments({
          role: "users",
        });
        const totalProducts = await productCollection.estimatedDocumentCount();
        const totalReview = await reviewCollection.estimatedDocumentCount();
        const acceptedCount = await productCollection.countDocuments({
          status: "Accepted",
        });
        const rejectedCount = await productCollection.countDocuments({
          status: "Rejected",
        });
        const pendingCount = await productCollection.countDocuments({
          status: "pending",
        });

        res.send({
          users: {
            total: totalUsers,
            admins: adminCount,
            moderators: moderatorCount,
            regular: userCount,
          },
          products: {
            total: totalProducts,
            accepted: acceptedCount,
            rejected: rejectedCount,
            pending: pendingCount,
            review: totalReview,
          },
        });
      } catch (error) {
        res.status(500).send({ message: "Internal server error" });
      }
    });

    app.get("/product", async (req, res) => {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 6;
      const skip = (page - 1) * limit;

      const filter = { status: "Accepted" };

      const total = await productCollection.countDocuments(filter);
      const result = await productCollection
        .find(filter)
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      res.send({
        products: result,
        total,
        page,
        totalPages: Math.ceil(total / limit),
      });
    });

    app.get("/product-details/:id", verifyJWT, async (req, res) => {
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };

      const result = await productCollection.findOne(query);
      res.send(result);
    });

    app.get("/feature-product", async (req, res) => {
      const query = { status: "Accepted", isFeatured: true };
      const result = await productCollection
        .find(query)
        .sort({ timestamp: -1 })
        .toArray();

      res.send(result);
    });

    app.get("/trending-products", async (req, res) => {
      try {
        const query = { status: "Accepted" };
        const trendingProducts = await productCollection
          .find(query)
          .sort({ votes: -1 })
          .limit(6)
          .toArray();

        res.status(200).json(trendingProducts);
      } catch (error) {
        res.status(500).json({ message: "Internal Server Error" });
      }
    });

    app.put("/vote-product/:id", async (req, res) => {
      const id = req.params.id;
      const { userEmail } = req.body;

      const filter = { _id: new ObjectId(id) };
      const product = await productCollection.findOne(filter);

      if (product.ownerEmail === userEmail) {
        return res.send({ isOwner: true });
      }
      if (product.voteDetails?.includes(userEmail)) {
        return res.send({ alreadyVoted: true });
      }

      const updateDoc = {
        $inc: { votes: 1 },
        $addToSet: { voteDetails: userEmail },
      };

      const result = await productCollection.updateOne(filter, updateDoc);
      res.send(result);
    });

    app.put("/product-update/:id", verifyJWT, async (req, res) => {
      const id = req.params.id;
      const query = { _id: new ObjectId(id) };

      const { productName, photo, description, externalLink, tags } = req.body;

      const updatedDoc = {
        productName,
        photo,
        description,
        externalLink,
        tags,
      };

      const result = await productCollection.updateOne(query, {
        $set: updatedDoc,
      });

      res.send(result);
    });

    app.patch(
      "/status-update/:id",
      verifyJWT,
      verifyAdmin,
      async (req, res) => {
        const id = req.params.id;
        const { status } = req.body;

        const query = { _id: new ObjectId(id) };
        let updatedDoc = {};

        if (status === "Admin") {
          updatedDoc = { $set: { role: "Admin" } };
        } else if (status === "Moderator") {
          updatedDoc = { $set: { role: "Moderator" } };
        } else {
          return res.status(400).send({ error: "Invalid status" });
        }

        try {
          const result = await usersCollection.updateOne(query, updatedDoc);
          res.send(result);
        } catch (error) {
          res.status(500).send({ error: "Internal Server Error" });
        }
      }
    );

    app.patch(
      "/product-status-update/:id",
      verifyJWT,
      verifyModerator,
      async (req, res) => {
        const id = req.params.id;
        const { status } = req.body;

        const query = { _id: new ObjectId(id) };
        let updatedDoc = {};

        if (status === "Accepted") {
          updatedDoc = { $set: { status: "Accepted" } };
        } else if (status === "Rejected") {
          updatedDoc = { $set: { status: "Rejected" } };
        } else if (status === "Featured") {
          updatedDoc = { $set: { isFeatured: true } };
        } else {
          return res.status(400).send({ error: "Invalid status" });
        }

        try {
          const result = await productCollection.updateOne(query, updatedDoc);
          res.send(result);
        } catch (error) {
          res.status(500).send({ error: "Internal Server Error" });
        }
      }
    );

    app.post("/create-payment-intent", verifyJWT, async (req, res) => {
      const { email, subscriptionCostInCents } = req.body;
      try {
        const paymentIntent = await stripe.paymentIntents.create({
          amount: subscriptionCostInCents,
          currency: "usd",
          payment_method_types: ["card"],
        });
        res.json({ clientSecret: paymentIntent.client_secret });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    app.post("/payments", verifyJWT, async (req, res) => {
      try {
        const { email, subscription_fee, transactionId, paymentMethod } =
          req.body;
        const result = await usersCollection.updateOne(
          { email },
          {
            $set: {
              subscription: true,
              postLimit: "Unlimited",
            },
          }
        );

        if (result?.modifiedCount === 0) {
          return res
            .status(404)
            .send({ message: "payment not found or already paid" });
        }
        const paymentData = {
          email,
          subscription_fee,
          paymentMethod,
          transactionId,
          paid_at_String: new Date().toISOString(),
          paid_at: new Date(),
        };

        const paymentResult = await paymentCollection.insertOne(paymentData);

        res.status(201).send({
          message: "Payment recorded and Parcel marked as paid!",
          insertedId: paymentResult.insertedId,
        });
      } catch (err) {
        res.status(500).json({ error: "Payment processing failed" });
      }
    });

    app.get("/product-review", async (req, res) => {
      try {
        const result = await reviewCollection
          .find()
          .sort({ timestamp: -1 })
          .toArray();
        res.status(200).send(result);
      } catch (error) {
        res.status(500).send({ message: "Failed to fetch product reviews" });
      }
    });

    app.get("/product-review/:id", verifyJWT, async (req, res) => {
      const id = req.params.id;
      const query = { productId: id };
      const result = await reviewCollection
        .find(query)
        .sort({ timestamp: -1 })
        .toArray();
      res.send(result);
    });

    app.post("/product-review", verifyJWT, async (req, res) => {
      const review = req.body;
      const result = await reviewCollection.insertOne(review);
      res.send(result);
    });

    // await client.db("admin").command({ ping: 1 });
    // console.log(
    //   "Pinged your deployment. You successfully connected to MongoDB!"
    // );
  } finally {
    // await client.close();
  }
}
run().catch(console.dir);

app.get("/", (req, res) => {
  res.send("AppOrbit Server");
});

app.listen(port, () => {
  console.log(`Sever is runing on port : ${port}`);
});
