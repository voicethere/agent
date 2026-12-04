import express from "express";

// A stand-in for your own backend. The flow's `lookup` node calls
// https://api.example.com/invoices/latest; the tests send that call here.
export const app = express();

app.get("/invoices/latest", (_req, res) => {
  res.json({ status: "overdue", amount: "120.00" });
});
