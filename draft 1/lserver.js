const express = require('express');
const mongoose = require('mongoose');
const app = express();
app.use(express.urlencoded({ extended: true }));

// Connect MongoDB
mongoose.connect('mongodb://127.0.0.1:27017/testdb')
.then(() => console.log("MongoDB Connected ✅"))
.catch(err => console.log(err));

// Simple User schema
const User = mongoose.model('User', {
  username: String,
  password: String
});

// Serve HTML
app.get('/', (req, res) => {
  res.sendFile(__dirname + '/login.html');
});

// Register
app.post('/register', async (req, res) => {
  const user = new User({
    username: req.body.username,
    password: req.body.password
  });

  await user.save();
  console.log("User registered:", req.body.username);
  res.send("User Registered ✅");
});

// Login
app.post('/login', async (req, res) => {
  const user = await User.findOne({
    username: req.body.username,
    password: req.body.password
  });

  if(user) {
    res.send("Login Successful ✅");
  } else {
    res.send("Invalid Credentials ❌");
  }
});

app.listen(3000, () => {
  console.log("Server running at http://localhost:3000");
});